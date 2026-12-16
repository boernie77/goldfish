// Sidecar-Untertitel: Untertitel-DATEIEN, die neben der Videodatei im
// Medienordner liegen (`Film.de.vtt`, `Film.en.srt`, …) — im Unterschied zu
// eingebetteten Spuren im Container, die ffprobe beim Scan erfasst und die in
// `item_streams` landen.
//
// Typischer Fall: yt-dlp lädt Untertitel ohne `--embed-subs` herunter und legt
// sie als `<Videoname>.<sprache>.vtt` daneben. Der Scanner indexiert nur
// Video-/Audio-Endungen (`supportedExt`), diese Dateien waren daher für
// Goldfish komplett unsichtbar.
//
// Erfasst werden sie beim Scan (items.subtitle_files, siehe internal/sidecar);
// die Wiedergabe liest nur die Datenbank, weil das Auflisten des Ordners
// Sekunden dauern kann. Nur ein noch nie erfasstes Item wird einmal live
// gesucht. Eine nachträglich hinzugelegte Datei erscheint nach dem nächsten Scan.
//
// ⚠ Die synthetischen Stream-Indizes (sidecarIndexBase + n) müssen zwischen
// dem `playbackInfo`-Aufruf und der späteren `/api/subtitle/{id}/{idx}.vtt`-
// Anfrage stabil bleiben — deshalb ist die Fundliste nach Dateipfad sortiert.
// Genau dadurch braucht KEIN Client eine Änderung: alle fallen für unbekannte
// Codecs ohnehin auf `/api/subtitle/{id}/{index}.vtt` zurück.
package api

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/boernie77/goldfish/internal/model"
	"github.com/boernie77/goldfish/internal/sidecar"
)

// sidecarIndexBase: Start der synthetischen Indizes für Sidecar-Untertitel.
// Muss oberhalb der bereits belegten Bereiche liegen (Whisper 2000+, OCR
// 2100+) und weit oberhalb echter ffprobe-Stream-Indizes.
const sidecarIndexBase = 2200

type sidecarSub = sidecar.Sub

// findSidecarSubs sucht live im Ordner (nil bei Lesefehler).
func findSidecarSubs(videoPath string) []sidecarSub {
	subs, _ := sidecar.Find(videoPath)
	return subs
}

// itemSidecars liefert die beim Scan erfassten Untertitel-Dateien eines Items.
func (s *Server) itemSidecars(it *model.Item) []sidecarSub {
	if raw, err := s.Store.SubtitleIndex(it.ID); err == nil {
		if subs, ok := sidecar.Decode(it.Path, raw); ok {
			return subs
		}
	}
	subs, err := sidecar.Find(it.Path)
	if err != nil {
		return nil
	}
	if err := s.Store.SetSubtitleIndex(it.Path, sidecar.Encode(it.Path, subs)); err != nil {
		log.Printf("[subtitle] item %d: Untertitel-Index speichern: %v", it.ID, err)
	}
	return subs
}

// sidecarSubLabel baut den im Dropdown gezeigten Namen. Das 📄 grenzt die Datei
// sichtbar von eingebetteten Spuren ab, analog 🎤 (KI) und 📝 (OCR).
func sidecarSubLabel(sc sidecarSub) string {
	lang := "Untertitel"
	if sc.Language != "" {
		lang = sidecarLangLabel(sc.Language)
	}
	parts := []string{}
	if sc.Forced {
		parts = append(parts, "Forced")
	}
	parts = append(parts, sc.Notes...)
	suffix := "Datei"
	if len(parts) > 0 {
		suffix = "Datei · " + strings.Join(parts, " · ")
	}
	return fmt.Sprintf("📄 %s (%s)", lang, suffix)
}

// sidecarLangLabel: deutscher Sprachname zu einem 3-Buchstaben-Code. Bewusst
// eine eigene, kleine Tabelle statt whisperLangLabel (das kennt nur de/en/it
// und arbeitet auf 2-Buchstaben-Codes).
var sidecarLangNames = map[string]string{
	"deu": "Deutsch", "eng": "Englisch", "fra": "Französisch", "spa": "Spanisch",
	"ita": "Italienisch", "nld": "Niederländisch", "por": "Portugiesisch",
	"pol": "Polnisch", "rus": "Russisch", "jpn": "Japanisch", "kor": "Koreanisch",
	"zho": "Chinesisch", "tur": "Türkisch", "ces": "Tschechisch", "hun": "Ungarisch",
	"swe": "Schwedisch", "dan": "Dänisch", "fin": "Finnisch", "nor": "Norwegisch",
	"ell": "Griechisch", "heb": "Hebräisch", "hin": "Hindi", "ukr": "Ukrainisch",
	"ron": "Rumänisch", "ara": "Arabisch", "tha": "Thai", "vie": "Vietnamesisch",
	"ind": "Indonesisch",
}

func sidecarLangLabel(code string) string {
	if n, ok := sidecarLangNames[code]; ok {
		return n
	}
	return strings.ToUpper(code)
}

// serveSidecarSubtitle liefert die Sidecar-Datei als WebVTT aus.
// `.vtt` geht unverändert raus, alles andere wandelt ffmpeg einmalig und legt
// das Ergebnis im selben Cache ab wie extrahierte eingebettete Spuren.
func (s *Server) serveSidecarSubtitle(w http.ResponseWriter, r *http.Request, itemID int64, sc sidecarSub, idxStr string) {
	out := sc.Path
	if sc.Ext != ".vtt" {
		cacheDir := filepath.Join(s.SubsDir, fmt.Sprintf("%d", itemID))
		if err := os.MkdirAll(cacheDir, 0o755); err != nil {
			writeError(w, 500, err.Error())
			return
		}
		out = filepath.Join(cacheDir, "sidecar-"+idxStr+".vtt")
		// Neu wandeln, wenn der Cache fehlt ODER die Quelldatei neuer ist
		// (eine nachgelieferte, korrigierte .srt soll nicht ewig aus dem
		// Cache überdeckt bleiben).
		stale := true
		if ci, err := os.Stat(out); err == nil {
			if si, serr := os.Stat(sc.Path); serr == nil && !si.ModTime().After(ci.ModTime()) {
				stale = false
			}
		}
		if stale {
			cmd := exec.CommandContext(r.Context(), "ffmpeg",
				"-hide_banner", "-loglevel", "error", "-y",
				"-i", sc.Path,
				"-c:s", "webvtt",
				out,
			)
			if err := cmd.Run(); err != nil {
				_ = os.Remove(out)
				log.Printf("[subtitle] item %d Sidecar %s: WebVTT-Wandlung fehlgeschlagen: %v", itemID, filepath.Base(sc.Path), err)
				writeError(w, 500, "Untertitel-Wandlung fehlgeschlagen: "+err.Error())
				return
			}
		}
	}
	f, err := os.Open(out)
	if err != nil {
		writeError(w, 404, "Untertitel-Datei nicht lesbar")
		return
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	w.Header().Set("Content-Type", "text/vtt; charset=utf-8")
	// Kürzer als die 24 h der extrahierten Spuren: eine Datei im Medienordner
	// kann jederzeit ersetzt werden, ohne dass sich die Item-ID ändert.
	w.Header().Set("Cache-Control", "public, max-age=300")
	http.ServeContent(w, r, out, info.ModTime(), f)
}
