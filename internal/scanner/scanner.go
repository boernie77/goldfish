package scanner

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/boernie77/goldfish/internal/mediainput"
	"github.com/boernie77/goldfish/internal/sidecar"
	"github.com/boernie77/goldfish/internal/model"
	"github.com/boernie77/goldfish/internal/nameparser"
	"github.com/boernie77/goldfish/internal/store"
)

// streamsFromProbe baut die strukturierte Stream-Liste für die DB aus ffprobe.
func streamsFromProbe(p probeResult) []model.ItemStream {
	out := make([]model.ItemStream, 0, len(p.Streams))
	for _, s := range p.Streams {
		if s.CodecType == "" || s.CodecType == "data" || s.CodecType == "attachment" {
			continue
		}
		st := model.ItemStream{
			Index:      s.Index,
			Type:       s.CodecType,
			Codec:      s.CodecName,
			Channels:   s.Channels,
			FieldOrder: s.FieldOrder,
		}
		if s.Tags != nil {
			if v, ok := s.Tags["language"]; ok {
				st.Language = v
			}
			if v, ok := s.Tags["title"]; ok {
				st.Title = v
			}
		}
		if s.Disposition != nil {
			if s.Disposition["default"] == 1 {
				st.IsDefault = true
			}
			if s.Disposition["forced"] == 1 {
				st.IsForced = true
			}
		}
		out = append(out, st)
	}
	return out
}

var supportedExt = map[string]bool{
	".mp4": true,
	".mkv": true,
	".mov": true,
	".avi": true,
	".wmv": true,
	".flv": true,
	// Blu-ray-Abbilder: ffmpeg liest sie über "bluray:" (siehe mediainput).
	".iso": true,
	// Musik-Bibliotheken (kind=music, seit 2026-09-04)
	".mp3":  true,
	".flac": true,
	".m4a":  true,
	".ogg":  true,
	".opus": true,
	".wav":  true,
	// .m4b: Standard-Hörbuch-Container (MPEG-4 Audio, oft mit Kapitel-Chapters).
	// Ohne diese Extension wurden Hörbücher (z.B. David-Baldacci-Serien) vom
	// Scanner komplett übersprungen — User-Bericht 2026-09-04: "findet sie
	// über die Suche nicht" (sie waren gar nicht erst in der DB gelandet).
	".m4b": true,
}

// musicExt: Teilmenge von supportedExt, die als Audio-Bibliothek behandelt
// wird (Tag-Extraktion statt Video-Thumbnail, siehe probeItem/makeThumbnail-
// Aufrufer in run()).
var musicExt = map[string]bool{
	".mp3":  true,
	".flac": true,
	".m4a":  true,
	".ogg":  true,
	".opus": true,
	".wav":  true,
	".m4b":  true,
}

type Scanner struct {
	store    *store.Store
	thumbDir string
	// albumArtDir: Cache-Verzeichnis für Musik-Cover, gleiche Konvention wie
	// der Poster-Cache (siehe SetAlbumArtDir). Leer = Cover-Extraktion no-opt.
	albumArtDir string

	mu          sync.Mutex
	status      model.ScanStatus
	cancel      context.CancelFunc
	onComplete  func() // optionaler Callback nach Scan-Ende
	folderStats map[string]model.ScanFolderStats
	startedAt   time.Time
	// Detail-Listen für den Scan-Abschluss-Dialog: Vollständige rel_paths
	// pro Kategorie. Werden in das ScanSummary serialisiert, damit das UI
	// bei Klick auf eine Statistik die einzelnen Dateien anzeigen kann.
	newPaths     []string
	updatedPaths []string
	removedPaths []string
	// Durchlauf über mehrere Bibliotheken, siehe BeginBatch.
	batchActive bool
	batchTotal  int
	batch       []model.ScanSummary

	// pauseCheck: wenn gesetzt und true zurückgibt, pausiert der Scan
	// zwischen zwei Dateien (vor dem jeweils teuren ffprobe-Aufruf) — von
	// main.go aus playback.Active() gespeist. User-Wunsch 2026-09-11:
	// "wenn etwas abgespielt wird, muss ein Scan auch pausieren oder
	// reduziert werden, das hat immer Vorrang". Anders als bei
	// Introskip/OCR/Trickplay (siehe dort) läuft KEIN "pausiert auch
	// während eines Scans"-Fall in die andere Richtung — der Scan selbst
	// hat neben laufender Wiedergabe die höchste Priorität aller
	// Hintergrund-Worker.
	pauseCheck func() bool
}

// SetPauseCheck registriert die Pause-Bedingung (siehe Scanner.pauseCheck).
func (sc *Scanner) SetPauseCheck(fn func() bool) {
	sc.pauseCheck = fn
}

func (sc *Scanner) paused() bool {
	return sc.pauseCheck != nil && sc.pauseCheck()
}

// waitWhilePaused blockiert, solange paused() true liefert (kurzes Polling),
// respektiert aber ctx-Abbruch (Scan-Cancel).
func (sc *Scanner) waitWhilePaused(ctx context.Context) error {
	for sc.paused() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
	return nil
}

func New(s *store.Store, thumbDir string) *Scanner {
	_ = os.MkdirAll(thumbDir, 0o755)
	sc := &Scanner{store: s, thumbDir: thumbDir}
	sc.loadLastReport()
	return sc
}

// lastReportKey: Settings-Schlüssel für den letzten Scan-Bericht (2026-09-27).
// Vorher lag er nur im Speicher — jeder Neustart (Deploy!) warf ihn weg,
// auch direkt nachdem ein langer Scan über alle Bibliotheken fertig war.
const lastReportKey = "last_scan_report"

type lastReport struct {
	LastSummary *model.ScanSummary  `json:"lastSummary,omitempty"`
	Batch       []model.ScanSummary `json:"batch,omitempty"`
}

// saveLastReportLocked schreibt den aktuellen Bericht in die Datenbank.
// Der Aufrufer MUSS sc.mu halten. Fehler sind nicht kritisch (nur Anzeige)
// und werden bewusst verschluckt — store-Methoden loggen nicht selbst, und
// der Scanner soll wegen eines Anzeige-Berichts nie scheitern.
func (sc *Scanner) saveLastReportLocked() {
	if sc.store == nil {
		return
	}
	raw, err := json.Marshal(lastReport{LastSummary: sc.status.LastSummary, Batch: sc.batch})
	if err != nil {
		return
	}
	_ = sc.store.SetSetting(lastReportKey, string(raw))
}

// loadLastReport stellt den Bericht nach einem Neustart wieder her.
func (sc *Scanner) loadLastReport() {
	if sc.store == nil {
		return
	}
	raw, err := sc.store.GetSetting(lastReportKey, "")
	if err != nil || raw == "" {
		return
	}
	var r lastReport
	if json.Unmarshal([]byte(raw), &r) != nil {
		return
	}
	sc.status.LastSummary = r.LastSummary
	sc.batch = r.Batch
}

// SetAlbumArtDir setzt das Cache-Verzeichnis für aus Musikdateien extrahierte
// Cover (embedded APIC/PICTURE-Block). Wird in main.go auf denselben Ordner
// wie der Poster-Cache gesetzt (gleiche Flat-Dir-Konvention, eigener
// Dateiname-Präfix "album_").
func (sc *Scanner) SetAlbumArtDir(dir string) {
	sc.mu.Lock()
	sc.albumArtDir = dir
	sc.mu.Unlock()
}

// OnComplete registriert einen Callback, der nach jedem Scan-Ende aufgerufen wird.
func (sc *Scanner) OnComplete(fn func()) {
	sc.mu.Lock()
	sc.onComplete = fn
	sc.mu.Unlock()
}

func (sc *Scanner) Status() model.ScanStatus {
	sc.mu.Lock()
	defer sc.mu.Unlock()
	st := sc.status
	if sc.batchActive || len(sc.batch) > 1 {
		st.BatchActive = sc.batchActive
		st.BatchTotal = sc.batchTotal
		st.BatchDone = len(sc.batch)
	}
	if !sc.batchActive && len(sc.batch) > 1 {
		st.BatchSummaries = append([]model.ScanSummary(nil), sc.batch...)
	}
	return st
}

// BeginBatch beginnt einen Durchlauf über total Bibliotheken: die Berichte
// der folgenden Einzelscans werden gesammelt statt überschrieben, bis
// EndBatch. Ein Einzelscan außerhalb eines Durchlaufs verwirft die Sammlung.
func (sc *Scanner) BeginBatch(total int) {
	sc.mu.Lock()
	sc.batchActive = true
	sc.batchTotal = total
	sc.batch = nil
	sc.mu.Unlock()
}

// EndBatch schließt den Durchlauf ab; Status() liefert danach alle Berichte.
func (sc *Scanner) EndBatch() {
	sc.mu.Lock()
	sc.batchActive = false
	sc.saveLastReportLocked()
	sc.mu.Unlock()
}

func (sc *Scanner) Cancel() {
	sc.mu.Lock()
	if sc.cancel != nil {
		sc.cancel()
	}
	sc.mu.Unlock()
}

// Start kicks off a scan in the background. Returns error if one is already running.
// force=true ignoriert die mtime-Optimierung und probt jede Datei neu.
// Start startet einen Scan. folder="" bedeutet komplette Library; sonst wird nur der
// angegebene rel_path-Unterbaum gescannt und Orphan-Delete bleibt auf diesen Ordner
// beschränkt.
// respectScanExcludes: nur Auto-Scan (unbeaufsichtigt, per Zeitplan) übergibt
// true — ein manueller Scan wird immer bewusst vom User ausgelöst, der weiß,
// ob z.B. eine externe Platte gerade angeschlossen ist, und soll deshalb
// IMMER alles scannen, unabhängig von scan_excluded_folders (User-Vorgabe
// 2026-09-09: "bei einem manuellen Scan aber mit dabei sind, egal wo sie
// gemountet oder gespeichert sind"). Auto-Scan respektiert die Liste, weil er
// unbeaufsichtigt läuft und bei fehlender Platte sonst Items faelschlich als
// verwaist löschen würde.
func (sc *Scanner) Start(lib model.Library, force bool, folder string, respectScanExcludes bool) error {
	sc.mu.Lock()
	if sc.status.Running {
		sc.mu.Unlock()
		return fmt.Errorf("scan läuft bereits")
	}
	folder = strings.TrimSuffix(strings.TrimPrefix(folder, "/"), "/")
	ctx, cancel := context.WithCancel(context.Background())
	sc.cancel = cancel
	sc.status = model.ScanStatus{Running: true, LibraryID: lib.ID, Force: force, Folder: folder}
	if !sc.batchActive {
		sc.batch = nil
	}
	sc.folderStats = map[string]model.ScanFolderStats{}
	sc.newPaths = nil
	sc.updatedPaths = nil
	sc.removedPaths = nil
	sc.startedAt = time.Now()
	sc.mu.Unlock()

	go func() {
		defer func() {
			sc.mu.Lock()
			sc.status.Running = false
			sc.cancel = nil
			// Summary-Snapshot für die UI bauen.
			summary := &model.ScanSummary{
				LibraryID:    lib.ID,
				LibraryName:  lib.Name,
				Folder:       folder,
				Force:        force,
				StartedAt:    sc.startedAt,
				FinishedAt:   time.Now(),
				Total:        sc.status.Total,
				New:          sc.status.New,
				Updated:      sc.status.Updated,
				Skipped:      sc.status.Skipped,
				Removed:      sc.status.Removed,
				Error:        sc.status.LastError,
				PerFolder:    sc.folderStats,
				NewPaths:     sc.newPaths,
				UpdatedPaths: sc.updatedPaths,
				RemovedPaths: sc.removedPaths,
			}
			sc.status.LastSummary = summary
			sc.batch = append(sc.batch, *summary)
			// Einzelscan sofort sichern; im Durchlauf erst am Ende (EndBatch).
			if !sc.batchActive {
				sc.saveLastReportLocked()
			}
			cb := sc.onComplete
			sc.mu.Unlock()
			if cb != nil {
				cb()
			}
		}()
		if err := sc.run(ctx, lib, force, folder, respectScanExcludes); err != nil {
			log.Printf("[scan] lib=%d folder=%q error: %v", lib.ID, folder, err)
			sc.mu.Lock()
			sc.status.LastError = err.Error()
			sc.mu.Unlock()
		}
	}()
	return nil
}

func (sc *Scanner) run(ctx context.Context, lib model.Library, force bool, folder string, respectScanExcludes bool) error {
	// Alle Quellordner der Bibliothek abfragen. Jede Datei trägt rel_path relativ
	// zum jeweiligen Quellpfad — dadurch tauchen gleichnamige Unterordner aus
	// verschiedenen Quellen als EIN "Ordner" in der UI auf (Multi-Path-Aggregation).
	paths, err := sc.store.LibraryPaths(lib.ID)
	if err != nil {
		return err
	}
	if len(paths) == 0 {
		paths = []string{lib.Path}
	}

	// Nur Auto-Scan respektiert die Ausschlussliste (siehe Doku-Kommentar an
	// Start). Bei einem manuellen Scan bleibt excludedFolders bewusst leer —
	// dieselben Walk-/Orphan-Codepfade unten werden dadurch automatisch zu
	// No-Ops, ohne eigene Verzweigung an jeder Stelle nötig zu machen.
	var excludedFolders []string
	if respectScanExcludes {
		var err error
		excludedFolders, err = sc.store.ListScanExcludedFolders(lib.ID)
		if err != nil {
			return err
		}
	}

	// Phase 1: Dateien sammeln (mit Info, aus welchem Root sie kommen)
	type fileRef struct {
		path string
		root string
	}
	var files []fileRef
	// Untertitel-Dateien je Ordner: fallen beim Durchlaufen ohnehin an.
	subFiles := map[string][]string{}
	for _, root := range paths {
		startDir := root
		if folder != "" {
			// Scope: nur diesen Unterordner scannen. Wenn er im aktuellen Root nicht
			// existiert, überspringen — der Ordner kann aus einer anderen Multi-Path-
			// Quelle stammen.
			scoped := filepath.Join(root, folder)
			if st, err := os.Stat(scoped); err != nil || !st.IsDir() {
				continue
			}
			startDir = scoped
		}
		err := filepath.WalkDir(startDir, func(path string, d fs.DirEntry, err error) error {
			// Intentional: bei einzelnen Datei-Fehlern (Permission denied, mitten im
			// Scan verschwundene Datei) den Walk fortsetzen statt abzubrechen. nil
			// statt err returnen ist hier Programm — `filepath.SkipDir` waere zu
			// aggressiv (uebergeht den ganzen Ordner), und das Bubblen des Errors
			// wuerde den Library-Scan komplett scheitern lassen.
			if err != nil {
				return nil //nolint:nilerr
			}
			if d.IsDir() {
				// Sample-Ordner komplett überspringen — die Teaser-Files sind redundant
				// zum Hauptfilm, gehören thematisch dazu und machen nur Rauschen in der
				// Library-Liste.
				if strings.EqualFold(d.Name(), "Sample") || strings.EqualFold(d.Name(), "Samples") {
					return filepath.SkipDir
				}
				// Admin-Ausschluss (z.B. eine nicht immer angeschlossene externe
				// Platte) — komplett vom Walk ausnehmen. Die zugehörigen
				// Bestands-Items werden weiter unten separat vor dem
				// Orphan-Cleanup geschützt (store.ItemPathsUnderFolders).
				if len(excludedFolders) > 0 {
					rel := strings.TrimPrefix(strings.TrimPrefix(path, root), "/")
					if store.IsRelPathExcluded(rel, excludedFolders) {
						return filepath.SkipDir
					}
				}
				return nil
			}
			if supportedExt[strings.ToLower(filepath.Ext(path))] {
				files = append(files, fileRef{path: path, root: root})
			}
			if sidecar.Exts[strings.ToLower(filepath.Ext(path))] {
				dir := filepath.Dir(path)
				subFiles[dir] = append(subFiles[dir], d.Name())
			}
			return nil
		})
		if err != nil {
			log.Printf("[scan] walk %s: %v", root, err)
		}
	}

	sc.mu.Lock()
	sc.status.Total = len(files)
	sc.status.Done = 0
	sc.mu.Unlock()

	keep := map[string]struct{}{}

	for _, ref := range files {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		sc.mu.Lock()
		sc.status.Current = ref.path
		sc.mu.Unlock()

		info, err := os.Stat(ref.path)
		if err != nil {
			log.Printf("[scan] stat %s: %v", ref.path, err)
			continue
		}

		existingMT, exists, _ := sc.store.GetItemModTime(ref.path)
		if !force && exists && existingMT.Equal(info.ModTime()) {
			keep[ref.path] = struct{}{}
			sc.mu.Lock()
			sc.status.Done++
			sc.status.Skipped++
			sc.mu.Unlock()
			continue
		}

		if err := sc.waitWhilePaused(ctx); err != nil {
			return err
		}
		item, err := sc.probeItem(ctx, lib, ref.root, ref.path, info)
		if err != nil {
			log.Printf("[scan] probe %s: %v", ref.path, err)
			sc.mu.Lock()
			sc.status.Done++
			sc.mu.Unlock()
			continue
		}

		// Musik-Dateien haben kein Video-Frame zum Thumbnail-Ziehen — Cover
		// kommt stattdessen einmalig pro Album nach der Album-Gruppierung
		// unten (extractAlbumCovers), nicht pro Track.
		if lib.Kind != model.KindMusic {
			sc.makeThumbnail(ctx, item)
		}
		if err := sc.store.UpsertItem(item); err != nil {
			log.Printf("[scan] upsert %s: %v", ref.path, err)
		}
		// Stream-Liste persistent machen (nach UpsertItem, damit item.ID stabil ist)
		if len(item.Streams) > 0 {
			if itID, _ := sc.store.ItemIDByPath(ref.path); itID > 0 {
				_ = sc.store.ReplaceItemStreams(itID, item.Streams)
			}
		}
		keep[ref.path] = struct{}{}

		// Top-Level-Ordner ableiten (rel_path[0]) für Per-Folder-Statistik.
		topFolder := topLevelFolder(item.RelPath)

		sc.mu.Lock()
		sc.status.Done++
		if exists {
			sc.status.Updated++
			sc.bumpFolderCounter(topFolder, false)
			sc.updatedPaths = append(sc.updatedPaths, item.RelPath)
		} else {
			sc.status.New++
			sc.bumpFolderCounter(topFolder, true)
			sc.newPaths = append(sc.newPaths, item.RelPath)
		}
		sc.mu.Unlock()
	}

	// Untertitel-Dateien zu den Videos festhalten – auch für unveränderte,
	// eine Datei kann nachträglich dazugekommen oder verschwunden sein.
	for _, ref := range files {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		subs := sidecar.Match(ref.path, subFiles[filepath.Dir(ref.path)])
		if err := sc.store.SetSubtitleIndex(ref.path, sidecar.Encode(ref.path, subs)); err != nil {
			log.Printf("[scan] Untertitel-Index %s: %v", ref.path, err)
		}
	}

	// Ausgeschlossene Ordner werden nie gewalkt — ihre Items landen deshalb
	// nie in `keep`. Ohne diesen Schutz würde das Orphan-Cleanup gleich
	// darunter sie fälschlich als verschwunden werten und aus der DB
	// löschen (die Dateien selbst blieben unangetastet, aber Goldfish würde
	// sie "vergessen"). Betrifft typischerweise externe Platten, die nicht
	// dauerhaft eingesteckt sind.
	if len(excludedFolders) > 0 {
		protected, err := sc.store.ItemPathsUnderFolders(lib.ID, excludedFolders)
		if err != nil {
			log.Printf("[scan] lib=%d: ItemPathsUnderFolders: %v", lib.ID, err)
		}
		for _, p := range protected {
			keep[p] = struct{}{}
		}
	}

	// Orphan-Cleanup. Per-Folder-Removed + Detail-Liste brauchen wir VOR
	// dem SQL-DELETE — die Items sind danach weg.
	removedPerFolder := map[string]int{}
	var orphans []string
	if folder == "" {
		orphans, _ = sc.store.ListItemPathsNotInSet(lib.ID, keep)
	} else {
		orphans, _ = sc.store.ListItemPathsInFolderNotInSet(lib.ID, folder, keep)
	}
	sc.mu.Lock()
	for _, p := range orphans {
		rel := relPathFor(paths, p)
		tf := topLevelFolder(rel)
		removedPerFolder[tf]++
		sc.removedPaths = append(sc.removedPaths, rel)
	}
	sc.mu.Unlock()
	var removed int
	if folder == "" {
		removed, err = sc.store.DeleteItemsNotInSet(lib.ID, keep)
	} else {
		removed, err = sc.store.DeleteItemsInFolderNotInSet(lib.ID, folder, keep)
	}
	if err != nil {
		return err
	}
	sc.mu.Lock()
	sc.status.Removed = removed
	for f, n := range removedPerFolder {
		stats := sc.folderStats[f]
		stats.Removed = n
		sc.folderStats[f] = stats
	}
	sc.mu.Unlock()
	log.Printf("[scan] lib=%d folder=%q fertig: %d Dateien aus %d Quellen, %d entfernt",
		lib.ID, folder, len(files), len(paths), removed)

	// Bilder (nur Bibliotheken mit images_enabled): eigener Durchgang, eigene Tabelle.
	if lib.ImagesEnabled {
		if err := sc.scanImages(ctx, lib, paths, force, folder, excludedFolders); err != nil {
			log.Printf("[scan] lib=%d Bilder: %v", lib.ID, err)
		}
	}

	// Musik: Artist/Album-Gruppierung + Cover-Extraktion aus der Audiodatei
	// selbst (MusicBrainz/Cover-Art-Archive-Fallback läuft separat im
	// MusicWorker, getriggert über sc.OnComplete in main.go).
	if lib.Kind == model.KindMusic {
		if err := sc.store.GroupMusicAlbums(lib.ID); err != nil {
			log.Printf("[scan] music album grouping lib=%d: %v", lib.ID, err)
		} else {
			sc.extractAlbumCovers(ctx, lib.ID)
		}
	}
	return nil
}

// extractAlbumCovers zieht für jedes Album ohne Cover EINMAL das eingebettete
// Bild (ID3-APIC bzw. FLAC/Vorbis METADATA_BLOCK_PICTURE) aus der ersten
// Track-Datei — nicht pro Track, das Cover gehört zum Album. Fehlschlag (kein
// eingebettetes Bild vorhanden) ist der Normalfall bei vielen Dateien und
// fällt durch zum MusicWorker-Fallback (MusicBrainz+Cover Art Archive).
func (sc *Scanner) extractAlbumCovers(ctx context.Context, libraryID int64) {
	if sc.albumArtDir == "" {
		return
	}
	albums, err := sc.store.PendingAlbumsForCoverExtraction(libraryID)
	if err != nil {
		log.Printf("[scan] pending album covers lib=%d: %v", libraryID, err)
		return
	}
	for _, album := range albums {
		path, err := sc.store.FirstTrackPathForAlbum(album.ID)
		if err != nil || path == "" {
			continue
		}
		out := filepath.Join(sc.albumArtDir, fmt.Sprintf("album_%d.jpg", album.ID))
		cctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		cmd := exec.CommandContext(cctx, "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
			"-i", path, "-an", "-vcodec", "copy", out)
		runErr := cmd.Run()
		cancel()
		if runErr != nil {
			// Kein eingebettetes Cover (häufigster Fall) oder ffmpeg-Fehler —
			// fällt durch zum MusicWorker-Fallback, cover_source bleibt ''.
			_ = os.Remove(out)
			continue
		}
		info, statErr := os.Stat(out)
		if statErr != nil || info.Size() == 0 {
			_ = os.Remove(out)
			continue
		}
		if err := sc.store.SetMusicAlbumCover(album.ID, "embedded", ""); err != nil {
			log.Printf("[scan] set album cover lib=%d album=%d: %v", libraryID, album.ID, err)
		}
	}
}

// topLevelFolder extrahiert das erste rel_path-Segment. Files direkt im
// Library-Root liefern "".
func topLevelFolder(rel string) string {
	if rel == "" {
		return ""
	}
	if idx := strings.Index(rel, "/"); idx > 0 {
		return rel[:idx]
	}
	return ""
}

// relPathFor sucht den passenden Library-Pfad-Prefix und liefert den Rest
// als rel_path. Fallback: leerer String.
func relPathFor(roots []string, fullPath string) string {
	for _, root := range roots {
		if strings.HasPrefix(fullPath, root+"/") {
			return strings.TrimPrefix(fullPath, root+"/")
		}
		if strings.HasPrefix(fullPath, root) {
			return strings.TrimPrefix(fullPath, root+"/")
		}
	}
	return ""
}

// bumpFolderCounter erhöht den New- oder Updated-Counter pro Folder.
// Caller MUSS sc.mu halten.
func (sc *Scanner) bumpFolderCounter(folder string, isNew bool) {
	if sc.folderStats == nil {
		sc.folderStats = map[string]model.ScanFolderStats{}
	}
	stats := sc.folderStats[folder]
	if isNew {
		stats.New++
	} else {
		stats.Updated++
	}
	sc.folderStats[folder] = stats
}

// --- ffprobe ---

type probeFormat struct {
	Duration string            `json:"duration"`
	Size     string            `json:"size"`
	BitRate  string            `json:"bit_rate"`
	Format   string            `json:"format_name"`
	Tags     map[string]string `json:"tags"`
}

type probeStream struct {
	Index       int               `json:"index"`
	CodecType   string            `json:"codec_type"`
	CodecName   string            `json:"codec_name"`
	Width       int               `json:"width"`
	Height      int               `json:"height"`
	Channels    int               `json:"channels"`
	FieldOrder  string            `json:"field_order"`
	Disposition map[string]int    `json:"disposition"`
	Tags        map[string]string `json:"tags"`
}

type probeResult struct {
	Format  probeFormat   `json:"format"`
	Streams []probeStream `json:"streams"`
}

func (sc *Scanner) probeItem(ctx context.Context, lib model.Library, root, path string, info os.FileInfo) (*model.Item, error) {
	probeArgs := append([]string{"-v", "quiet", "-print_format", "json", "-show_format", "-show_streams"},
		mediainput.ProbeOpts(path)...)
	cmd := exec.CommandContext(ctx, "ffprobe", append(probeArgs, mediainput.Arg(path))...)
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("ffprobe: %w", err)
	}
	var p probeResult
	if err := json.Unmarshal(out, &p); err != nil {
		return nil, err
	}

	it := &model.Item{
		LibraryID:  lib.ID,
		Path:       path,
		Title:      strings.TrimSuffix(filepath.Base(path), filepath.Ext(path)),
		Container:  normalizeContainer(p.Format.Format, filepath.Ext(path)),
		SizeBytes:  info.Size(),
		ModTime:    info.ModTime(),
		ReleasedAt: extractReleaseTime(p, info.ModTime()),
	}
	if mediainput.IsDisc(path) {
		// Dateiname eines Abbilds ist meist nichtssagend (fb-regrettingyou-bd);
		// der Release-Ordner trägt den Titel.
		it.Container = "iso"
		if t := nameparser.ParseFile(filepath.Base(filepath.Dir(path))).Title; t != "" {
			it.Title = t
		}
	}
	rel, err := filepath.Rel(root, path)
	if err == nil {
		it.RelPath = rel
	}
	if d, err := strconv.ParseFloat(p.Format.Duration, 64); err == nil {
		it.DurationSec = d
	}
	if br, err := strconv.Atoi(p.Format.BitRate); err == nil {
		it.BitrateKbps = br / 1000
	}
	for _, s := range p.Streams {
		switch s.CodecType {
		case "video":
			// 🔴 Bug 2026-09-04: MP3/FLAC/M4A-Dateien mit eingebettetem Cover
			// (ID3-APIC o.ä.) haben in ffprobe einen ZUSÄTZLICHEN "video"-Stream
			// für das Bild (disposition.attached_pic=1, meist codec mjpeg/png,
			// 1 Frame). Ohne diesen Ausschluss setzte JEDE Musikdatei mit
			// Cover VideoCodec — playback.Decide() sah dadurch fälschlich ein
			// "Video" statt reines Audio und erzwang einen unnötigen (und für
			// ein Einzelbild sinnlosen) HLS-Transcode: lange Startverzögerung
			// + kaputte Wiedergabe ("Failed to set MediaSource duration",
			// User-Bericht 2026-09-04 "lange Verzögerungen" + Player-Fehler).
			if s.Disposition["attached_pic"] == 1 {
				continue
			}
			if it.VideoCodec == "" {
				it.VideoCodec = s.CodecName
				it.Width = s.Width
				it.Height = s.Height
			}
		case "audio":
			if it.AudioCodec == "" {
				it.AudioCodec = s.CodecName
			}
		}
	}
	it.Streams = streamsFromProbe(p)
	// Musik-Tags (ID3/FLAC/Vorbis, bereits in p.Format.Tags vorhanden — bisher
	// nur für extractReleaseTime genutzt). Titel-Tag wird bevorzugt vor der
	// Dateiname-Ableitung oben, da Musikdateien fast immer einen sinnvollen
	// eingebetteten Titel haben.
	if lib.Kind == model.KindMusic {
		// "album_artist" VOR "artist": Store.GroupMusicAlbums gruppiert Tracks zu
		// Album-Kacheln strikt über (artist,album) — bei Musicals/Soundtrack-/
		// Compilation-Alben trägt jeder Track oft einen ANDEREN "artist"-Tag
		// (je nachdem, wer den Song singt), während "album_artist" für alle
		// Tracks des Albums identisch gesetzt ist (genau dafür existiert das Tag).
		// Mit "artist" zuerst zerfiel so ein Album in eine Einzel-Kachel PRO
		// TRACK, jede mit eigenem Cover (User-Report 2026-09-05: "Das Phantom
		// der Oper" zeigte für jeden Titel eine eigene Kachel statt EINEM Album
		// mit allen Liedern). Normale Alben mit nur einem "artist"-Tag (kein
		// "album_artist" gesetzt) sind unverändert betroffen, weil dann auf
		// "artist" zurückgefallen wird.
		it.Artist = lookupTag(p.Format.Tags, "album_artist", "artist")
		it.Album = lookupTag(p.Format.Tags, "album")
		it.Genre = lookupTag(p.Format.Tags, "genre")
		// Jahr aus dem Tag, NICHT aus ReleasedAt (das ist Datei-mtime-
		// Fallback-poisoned, siehe Kommentar bei items.year-addCol in
		// sqlite.go). "date" liefert oft ein volles Datum (z. B.
		// "2021-05-01") — die ersten 4 Ziffern reichen als Jahr.
		// lookupTag vergleicht ausschließlich gegen kleingeschriebene Keys
		// (siehe dortiger Kommentar) — "tyer"/"tdrc" MÜSSEN hier lowercase
		// sein, sonst matchen sie nie (Bug, im selben Review-Durchgang
		// gefunden und behoben, in dem dieser Aufruf entstand).
		if dateTag := lookupTag(p.Format.Tags, "date", "year", "originaldate", "tyer", "tdrc"); dateTag != "" {
			if m := yearTagRe.FindString(dateTag); m != "" {
				if y, err := strconv.Atoi(m); err == nil {
					it.Year = y
				}
			}
		}
		if track := lookupTag(p.Format.Tags, "track"); track != "" {
			if idx := strings.Index(track, "/"); idx > 0 {
				track = track[:idx]
			}
			if n, err := strconv.Atoi(strings.TrimSpace(track)); err == nil {
				it.TrackNo = n
			}
		}
		if title := lookupTag(p.Format.Tags, "title"); title != "" {
			it.Title = title
		}
	}
	return it, nil
}

// lookupTag sucht case-insensitiv nach dem ersten passenden Tag-Wert (Matroska/
// Vorbis-Tags sind oft GROSSBUCHSTABEN, MP4/ID3 meist lower_snake_case).
// Bei mehreren `keys` gilt deren Reihenfolge als Priorität (erster Treffer
// gewinnt) — dafür wird ERST eine case-insensitive Lookup-Map aus `tags`
// gebaut und DANACH `keys` in Reihenfolge geprüft. Die frühere Version
// iterierte stattdessen `tags` in der (von Go bewusst randomisierten)
// Map-Reihenfolge und gab den ERSTEN dabei gefundenen Match zurück, egal ob
// er in `keys` zuerst oder zuletzt stand — bei zwei vorhandenen Tags (z. B.
// "artist" UND "album_artist") war das Ergebnis dadurch nicht deterministisch
// vorhersagbar. Betraf konkret die Artist-Priorität für Musik-Alben.
// yearTagRe extrahiert die ersten 4 aufeinanderfolgenden Ziffern aus einem
// Datums-Tag ("2021-05-01" -> "2021", "1983" -> "1983").
var yearTagRe = regexp.MustCompile(`\d{4}`)

func lookupTag(tags map[string]string, keys ...string) string {
	byKey := make(map[string]string, len(tags))
	for k, v := range tags {
		if v != "" {
			byKey[strings.ToLower(k)] = v
		}
	}
	for _, want := range keys {
		if v, ok := byKey[want]; ok {
			return v
		}
	}
	return ""
}

// extractReleaseTime sucht in ffprobe-Tags nach einem plausiblen Aufnahme-/Erstelldatum.
// Priorität: yt-dlp-Upload-Tag DATE > QuickTime-creationdate > container-creation_time > stream-creation_time.
// Matching läuft case-insensitiv, da Matroska Tags in GROSSBUCHSTABEN schreibt (DATE),
// während MP4 lower_snake_case nutzt (creation_time).
func extractReleaseTime(p probeResult, fallback time.Time) time.Time {
	lookup := func(tags map[string]string, keys ...string) []string {
		// case-insensitive Suche
		norm := map[string]string{}
		for k, v := range tags {
			norm[strings.ToLower(k)] = v
		}
		var out []string
		for _, k := range keys {
			if v, ok := norm[strings.ToLower(k)]; ok && v != "" {
				out = append(out, v)
			}
		}
		return out
	}

	// 1. yt-dlp schreibt das YouTube-Upload-Datum als "DATE" (YYYYMMDD) ins Format-Tag.
	// 2. Apple QuickTime / Sony-Cams: "com.apple.quicktime.creationdate"
	// 3. Generisch: "creation_time", "date", "release_date", "recording_time"
	candidates := lookup(p.Format.Tags,
		"DATE", "date",
		"com.apple.quicktime.creationdate",
		"creation_time",
		"release_date",
		"recording_time",
	)
	for _, s := range p.Streams {
		candidates = append(candidates, lookup(s.Tags, "creation_time", "DATE", "date")...)
	}

	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
		"2006-01-02",
		"20060102", // yt-dlp
		"2006",
	}
	for _, c := range candidates {
		c = strings.TrimSpace(c)
		for _, l := range layouts {
			if t, err := time.Parse(l, c); err == nil && t.Year() > 1970 {
				return t
			}
		}
	}
	return fallback
}

func normalizeContainer(formatName, ext string) string {
	e := strings.TrimPrefix(strings.ToLower(ext), ".")
	if e != "" {
		return e
	}
	return strings.Split(formatName, ",")[0]
}

// --- Thumbnail ---

func (sc *Scanner) makeThumbnail(ctx context.Context, it *model.Item) {
	if it.DurationSec <= 0 {
		return
	}
	seek := it.DurationSec * 0.1
	if seek < 2 {
		seek = 2
	}
	if seek > 600 {
		seek = 600
	}

	sum := sha1.Sum([]byte(it.Path))
	fname := hex.EncodeToString(sum[:]) + ".jpg"
	out := filepath.Join(sc.thumbDir, fname)

	// Abbilder (40–95 GB) brauchen für Öffnen + Seek deutlich länger.
	thumbTimeout := 20 * time.Second
	if mediainput.IsDisc(it.Path) {
		thumbTimeout = 120 * time.Second
	}
	cctx, cancel := context.WithTimeout(ctx, thumbTimeout)
	defer cancel()
	thumbArgs := append([]string{"-hide_banner", "-loglevel", "error", "-y"}, mediainput.ProbeOpts(it.Path)...)
	thumbArgs = append(thumbArgs,
		"-ss", fmt.Sprintf("%.2f", seek),
		"-i", mediainput.Arg(it.Path),
		"-map", "0:v:0",
		"-vframes", "1",
		"-vf", "scale=480:-2",
		"-q:v", "5",
		out,
	)
	cmd := exec.CommandContext(cctx, "ffmpeg", thumbArgs...)
	if err := cmd.Run(); err != nil {
		log.Printf("[thumb] %s: %v", it.Path, err)
		return
	}
	it.ThumbPath = out
	it.HasThumb = true
}
