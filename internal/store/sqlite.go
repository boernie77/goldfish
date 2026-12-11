package store

import (
	"database/sql"
	"errors"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/boernie77/goldfish/internal/model"
	sqlite "modernc.org/sqlite"
)

// NATSORT-Collation einmalig registrieren — danach ist `COLLATE NATSORT` in
// jedem ORDER BY nutzbar (Zahlen werden als ganze Zahlen verglichen,
// case-insensitive). Wird nur einmal pro Prozess registriert; spaetere
// Aufrufe von Open koennen kein Re-Register triggern.
// ErrLastLibraryPath: eine Bibliothek muss immer mindestens einen Quellordner
// behalten (siehe `DeleteLibraryPath`-Kommentar für den Bug, den diese Sperre
// verhindert).
var ErrLastLibraryPath = errors.New("letzter Pfad einer Bibliothek kann nicht entfernt werden")

var registerNaturalOnce sync.Once

func registerNaturalCollation() {
	registerNaturalOnce.Do(func() {
		sqlite.MustRegisterCollationUtf8("NATSORT", naturalCompare)
	})
}

type Store struct {
	db *sql.DB
	// path: Dateipfad der SQLite-DB, wie an Open() übergeben — gebraucht für
	// Backup (VACUUM INTO) und Restore (Dateitausch), siehe backup.go.
	path string
	// forceAdminOnlyLibraries: siehe hardening.go / SetForceAdminOnlyLibraries.
	forceAdminOnlyLibraries map[string]bool
}

// defaultDBConns: Größe des Verbindungspools (siehe Open).
const defaultDBConns = 6

func dbConnCount() int {
	if v, err := strconv.Atoi(os.Getenv("GOLDFISH_DB_CONNS")); err == nil && v >= 1 && v <= 32 {
		return v
	}
	return defaultDBConns
}

func Open(path string) (*Store, error) {
	registerNaturalCollation()
	registerUnaccentFunction()
	// Mehrere Verbindungen (WAL erlaubt parallele Leser neben EINEM Schreiber):
	// vorher SetMaxOpenConns(1) — jede Anfrage wartete auf jede andere, eine
	// langsame Abfrage oder ein Scan blockierte den ganzen Server (Vorfall
	// 2026-09-20, 9 Minuten). Schreiber warten per busy_timeout (30 s) statt
	// sofort zu scheitern; _txlock=immediate nimmt die Schreibsperre schon beim
	// Begin() (sonst „database is locked" beim Lesen→Schreiben in einer
	// Transaktion). synchronous=NORMAL ist im WAL-Modus korruptionssicher (bei
	// Stromausfall kann nur die allerletzte Transaktion fehlen).
	// Notbremse ohne Neubau: Umgebungsvariable GOLDFISH_DB_CONNS=1 = altes Verhalten.
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(30000)&_pragma=foreign_keys(1)"+
		"&_pragma=synchronous(NORMAL)&_pragma=temp_store(MEMORY)&_pragma=cache_size(-16384)&_txlock=immediate")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(dbConnCount())
	db.SetMaxIdleConns(dbConnCount())
	s := &Store{db: db, path: path}
	if err := s.migrate(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

// --- Libraries ---

// --- Items ---

// ItemFilter fasst optionale Filter für ListItems zusammen.
type ItemFilter struct {
	LibraryID  int64   // einzelne Library (Legacy)
	LibraryIDs []int64 // mehrere Libraries (virtuelle Zusammenlegung); wird mit LibraryID ODER verknüpft
	Search     string
	Sort       string
	SortDir    string // "asc" | "desc" | "" (= Default-Richtung des Sort-Feldes)
	DateFrom   time.Time
	DateTo     time.Time
	Folder     string
	Watched    string
	Favorite   string
	// RatingFilter: "" (aus) | "unrated" (0 Sterne) | "min1" | "min2" | "exact3"
	// — persönliche Sternebewertung (user_item_state.rating), spiegelt den
	// Filter der Mac/iOS-App.
	RatingFilter string
	MatchState   string
	DupesOnly    bool // true = nur Items mit mehrfach vergebener metadata_id
	// FileDupesOnly: nur Items, deren (size_bytes, duration_sec) mit einem
	// anderen Item im selben Scope (LibraryID/LibraryIDs + Folder) übereinstimmt.
	// Ergänzung zu DupesOnly für Bibliotheken ohne TMDB-Metadata (kind=private) —
	// dort ist metadata_id meist NULL, sodass DupesOnly nie greift. Erkennt
	// z.B. versehentlich zweimal heruntergeladene identische Videodateien.
	FileDupesOnly bool
	MetadataID    int64 // 0 = aus; sonst nur Items mit exakt dieser metadata_id (Variants-Fetch)
	PersonTMDB    int64 // 0 = aus; sonst nur Items, deren Metadata (oder Parent-Show bei Episoden) diese Person listet
	PlaylistID    int64 // 0 = aus; sonst nur Items, die in dieser Playlist liegen (fuer Shuffle/Zufall in Playlist-Ansicht)
	// AnyPlaylist: nur Items, die in IRGENDEINER fuer diesen Nutzer sichtbaren
	// Playlist liegen. Fuer Zufallswiedergabe/Filter in der Playlist-UEBERSICHT,
	// wo keine einzelne Playlist geoeffnet ist. Wird ignoriert, wenn
	// PlaylistID gesetzt ist (die engere Angabe gewinnt).
	AnyPlaylist bool
	// InPlaylist: "" (aus) | "yes" | "no" — Filter "liegt in einer Playlist des
	// Nutzers" bzw. "liegt in keiner". Gleiche Sichtbarkeitsregel wie
	// ListPlaylistsForUser (eigene, plus besitzerlose nur fuer Admins).
	InPlaylist string
	MusicAlbumID  int64 // 0 = aus; sonst nur Tracks dieses Albums (fuer Shuffle/Zufall innerhalb eines geoeffneten Albums)
	// ExcludeAudiobooks: Hörbücher (.m4b) aus dem Zufalls-Pool ausschließen
	// (User-Wunsch 2026-09-04: "Bei Zufall Play dürfen Hörbücher nicht
	// berücksichtigt werden") — Extension ist ein zuverlässigeres Signal als
	// Genre-Tags (die bei Hörbüchern oft fehlen/uneinheitlich sind).
	ExcludeAudiobooks bool
	MinHeight         int      // 0 = aus; sonst nur Items mit height >= MinHeight
	MaxHeight         int      // 0 = aus; sonst nur Items mit height <= MaxHeight (exakter Bucket über Min+Max)
	ResBuckets        []string // Multi-Select-Auflösungs-Filter: 4k/2k/1080p/720p/576p/540p/480p/360p; mehrere → OR
	Interlaced        bool     // true = nur Items, deren Video-Stream field_order ∉ {progressive, unknown, ""}
	TrickplayStatus   string   // "" | "failed" | "pending" | "done" — Filter im Trickplay-Manager
	UserID            int64    // 0 = ungesetzt (Worker-Kontext); sonst pro-User-Zustand laden
	// IsAdmin: true = keine user_library_access-Einschränkung (Admins sehen alle Bibliotheken).
	// Nur relevant wenn UserID > 0 — vom Aufrufer aus dem eingeloggten User zu setzen.
	IsAdmin bool
	// MaxAgeRating: wenn > 0, werden Items mit metadata.age_rating > Max
	// ausgeblendet. 0 = keine Beschränkung (Admin-Default).
	MaxAgeRating int
	// Folders: Multi-Ordner-Filter (Zufallswiedergabe mit Ordner-Auswahl).
	// Nicht leer → ersetzt LibraryID/LibraryIDs/Folder komplett und filtert
	// stattdessen auf die ODER-Verknüpfung dieser Selektoren (auch über
	// mehrere Libraries hinweg möglich).
	Folders []FolderSelector
	// Genres: Multi-Select-Genre-Filter (User-Wunsch 2026-09-06), mehrere →
	// OR. Global nutzbar (Filme/Serien UND Musik) — matcht wahlweise gegen
	// metadata.genres (TMDB-JSON-Array-String, z.B. `["Drama","Krimi"]`) ODER
	// items.genre (Musik-Tag-Wert). Beide Felder werden immer gemeinsam
	// geprüft statt nach Library-Kind zu unterscheiden — ein Musik-Genre wie
	// "Rock" kommt praktisch nie in TMDB-Genres vor und umgekehrt, echte
	// Kollisionen sind kein realistisches Risiko.
	Genres []string
	// GenreSearch: Wortanfang-Suche über TMDB-Genres (eigene Sektion der Suche).
	GenreSearch string
	// SearchFuzzy: true = die Titel-/Artist-/Album-Suche (FTS5, siehe items.go)
	// schließt zusätzlich Präfix-Treffer ein (Wortfragmente, z.B. "star" findet
	// auch "starship"). Wird gesetzt, wenn der User im Frontend auf "N weitere
	// Treffer" klickt, nachdem die exakte FTS5-Wortsuche bereits Ergebnisse
	// zeigte. Wirkt nur zusammen mit Search != "" — die Cast-Namen-Suche
	// (Wortanfang-only) bleibt davon unberührt.
	SearchFuzzy bool
}

// FolderSelector wählt einen Ordner (rekursiv inkl. Unterordner) oder eine
// ganze Library für den Multi-Ordner-Filter aus. Folder="" = ganze Library.
type FolderSelector struct {
	LibraryID int64
	Folder    string
}

// Folder beschreibt einen virtuellen Unterordner innerhalb einer Bibliothek.
type Folder struct {
	Name string `json:"name"` // voller relativer Pfad (z.B. "a/Siterips")
	// ItemCount = Anzahl EINDEUTIGER Episoden/Titel (Dubletten mit gleicher
	// metadata_id, z.B. zwei Qualitäts-Varianten derselben Folge, zählen nur
	// einmal), nicht die Anzahl Dateizeilen — siehe topLevelFolders.
	ItemCount   int             `json:"itemCount"`
	ThumbItemID int64           `json:"thumbItemId"`
	MetadataID  int64           `json:"metadataId,omitempty"`
	Metadata    *model.Metadata `json:"metadata,omitempty"`
	Drilldown   bool            `json:"drilldown"` // true = Klick zeigt Subfolder statt flacher Liste
	// ImageCount/ThumbImageID: Bilder in/unter diesem Ordner (nur wenn die Bibliothek
	// images_enabled hat und der Client ?images=1 anfragt). Reine Bild-Ordner haben
	// ItemCount 0.
	ImageCount   int   `json:"imageCount,omitempty"`
	ThumbImageID int64 `json:"thumbImageId,omitempty"`
	// Excluded: dieser Ordner (oder ein Vorfahre davon) steht in
	// scan_excluded_folders — der Auto-Scan überspringt ihn (manuelle Scans
	// NICHT, siehe „Scan-Ausschlüsse" in CLAUDE.md). Rein informativ fürs
	// Frontend (🚫-Badge auf der Ordner-Kachel), ändert kein Scan-Verhalten.
	Excluded bool `json:"excluded,omitempty"`
	// AddedAt = MAX(items.added_at) aller Items in diesem Ordner (rekursiv wäre teurer,
	// Top-Level-Items reichen als Näherung). Ermöglicht Clients, Show-/Ordner-Kacheln nach
	// "Hinzugefügt" zu sortieren — der Browser sortiert Kacheln bisher immer nur alphabetisch
	// (grid.js `folderCollator`), die Apple-Apps nutzen das Feld seit 2026-09-03 clientseitig
	// für den Sort-Modus `.added` (ItemGridView.swift in GoldfishApple).
	AddedAt string `json:"addedAt,omitempty"`
	// MergedFolders: weitere physische Ordner, die auf dieselbe TMDB-Show gematcht sind
	// und deshalb hier zu EINER Kachel zusammengefasst wurden (siehe mergeFoldersBySameShow).
	// Rein informativ fürs Frontend (Tooltip o.ä.) — Klick auf die Kachel navigiert weiterhin
	// nur zu `Name` (dem Ordner mit den meisten Items), die hier gelisteten Ordner bleiben
	// über die normale Ordner-Navigation trotzdem erreichbar.
	MergedFolders []string `json:"mergedFolders,omitempty"`
}

// --- Trickplay ---

// --- Settings ---

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// parseDBTime ist defensiv: manche ffprobe-Tags kommen in Formaten, die
// modernc.org/sqlite beim Scan in time.Time nicht akzeptiert. Wir lesen als
// String ein und probieren mehrere Layouts. Leer/unparsebar → Zero-Time.
func parseDBTime(s string) time.Time {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}
	}
	// Ein Aggregat (MAX/MIN/SUM) über eine DATETIME-Spalte in einer
	// Subquery verliert bei modernc.org/sqlite die Typ-Affinität der
	// Spalte — der Treiber liefert dann Go's rohe time.Time.String()-Form
	// INKLUSIVE des Monotonic-Clock-Suffix ("... m=+0.000123456") zurück,
	// statt wie bei einem direkten Spaltenzugriff sauber zu konvertieren
	// (gefunden 2026-09-14 beim Musik-Album-"zuletzt abgespielt"-Aggregat,
	// music.go ListMusicAlbumsFiltered). Keine der Standard-Layouts unten
	// kann diesen variablen Suffix matchen — ihn abschneiden macht den Rest
	// wieder zum bekannten "2006-01-02 15:04:05.999999999 -0700 MST"-Format.
	if idx := strings.Index(s, " m="); idx != -1 {
		s = s[:idx]
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999999 -0700 MST",
		"2006-01-02 15:04:05.999999999-07:00",
		"2006-01-02 15:04:05-07:00",
		"2006-01-02T15:04:05.999999999",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
		"2006-01-02",
	}
	for _, l := range layouts {
		if t, err := time.Parse(l, s); err == nil {
			return t
		}
	}
	return time.Time{}
}

// --- Metadata ---

func nullInt(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func nullTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t
}
