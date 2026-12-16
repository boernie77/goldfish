// Package sidecar erkennt Untertitel-Dateien neben einer Videodatei
// (`Film.de.vtt`, `Film.en.srt`, …) und kodiert den beim Scan erfassten Stand.
package sidecar

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Exts: Endungen, die als Untertitel-Datei gelten. Alle vier wandelt
// ffmpeg verlässlich nach WebVTT (.vtt wird direkt durchgereicht).
// `.sub` (MicroDVD) fehlt absichtlich — das Format ist bildbasiert (mit .idx)
// oder frame-basiert und bräuchte die Bildrate, beides nichts für einen
// blinden Durchlauf.
var Exts = map[string]bool{
	".vtt": true,
	".srt": true,
	".ass": true,
	".ssa": true,
}

// langAliases bildet die in Dateinamen übliche Sprachschreibweise auf
// den 3-Buchstaben-Code ab, den ffprobe auch für eingebettete Spuren liefert.
// Damit greifen die Sprachnamen-Tabellen aller Clients unverändert.
var langAliases = map[string]string{
	"de": "deu", "deu": "deu", "ger": "deu", "german": "deu", "deutsch": "deu",
	"en": "eng", "eng": "eng", "english": "eng", "englisch": "eng",
	"fr": "fra", "fra": "fra", "fre": "fra", "french": "fra",
	"es": "spa", "spa": "spa", "spanish": "spa",
	"it": "ita", "ita": "ita", "italian": "ita",
	"nl": "nld", "nld": "nld", "dut": "nld", "dutch": "nld",
	"pt": "por", "por": "por", "portuguese": "por",
	"pl": "pol", "pol": "pol", "polish": "pol",
	"ru": "rus", "rus": "rus", "russian": "rus",
	"ja": "jpn", "jpn": "jpn", "japanese": "jpn",
	"ko": "kor", "kor": "kor", "korean": "kor",
	"zh": "zho", "zho": "zho", "chi": "zho", "chinese": "zho",
	"tr": "tur", "tur": "tur", "turkish": "tur",
	"cs": "ces", "ces": "ces", "cze": "ces", "czech": "ces",
	"hu": "hun", "hun": "hun", "hungarian": "hun",
	"sv": "swe", "swe": "swe", "swedish": "swe",
	"da": "dan", "dan": "dan", "danish": "dan",
	"fi": "fin", "fin": "fin", "finnish": "fin",
	"no": "nor", "nor": "nor", "norwegian": "nor",
	"el": "ell", "ell": "ell", "gre": "ell", "greek": "ell",
	"he": "heb", "heb": "heb", "hebrew": "heb",
	"hi": "hin", "hin": "hin", "hindi": "hin",
	"uk": "ukr", "ukr": "ukr", "ukrainian": "ukr",
	"ro": "ron", "ron": "ron", "rum": "ron", "romanian": "ron",
	"ar": "ara", "ara": "ara", "arabic": "ara",
	"th": "tha", "tha": "tha", "thai": "tha",
	"vi": "vie", "vie": "vie", "vietnamese": "vie",
	"id": "ind", "ind": "ind", "indonesian": "ind",
}

// flagTokens: Zusätze im Dateinamen, die KEINE Sprache benennen.
// `forced` wird als Flag ausgewertet, der Rest landet nur im Label.
var flagTokens = map[string]bool{
	"forced": true, "sdh": true, "cc": true, "hi": true,
	"default": true, "full": true, "orig": true, "auto": true,
	"und": true, // ISO-Code fuer "unbestimmt" — gueltig, aber keine Sprache
}

// Sub beschreibt eine gefundene Untertitel-Datei.
type Sub struct {
	Path     string   // absoluter Pfad der Untertitel-Datei
	Ext      string   // ".vtt" / ".srt" / ".ass" / ".ssa", kleingeschrieben
	Language string   // 3-Buchstaben-Code, "" wenn im Namen keiner steht
	Forced   bool     // Dateiname enthält "forced"
	Notes    []string // weitere Zusätze für das Label, z. B. "sdh"
}

// NormalizeLang liefert den 3-Buchstaben-Code zu einem Namens-Token,
// oder "" wenn das Token keine erkennbare Sprache ist. `en-orig`/`de-DE`
// (yt-dlp) werden am Bindestrich auf den Sprachteil reduziert.
func NormalizeLang(token string) string {
	t := strings.ToLower(strings.TrimSpace(token))
	if t == "" {
		return ""
	}
	if code, ok := langAliases[t]; ok {
		return code
	}
	// `de-DE`, `en-US`, `en-orig`, `pt_BR` → vorderer Teil entscheidet.
	if i := strings.IndexAny(t, "-_"); i > 0 {
		if code, ok := langAliases[t[:i]]; ok {
			return code
		}
	}
	return ""
}

// Find liest den Ordner der Videodatei und liefert die zugehörigen
// Untertitel-Dateien. Ein Lesefehler wird gemeldet, damit der Aufrufer ein
// „nicht lesbar" nicht als „keine Untertitel" speichert.
func Find(videoPath string) ([]Sub, error) {
	entries, err := os.ReadDir(filepath.Dir(videoPath))
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	return Match(videoPath, names), nil
}

// Match wählt aus den Dateinamen eines Ordners die Untertitel-Dateien, die zur
// Videodatei gehören: gleicher Dateiname-Stamm, danach optional Sprach-/
// Zusatz-Tokens. Kein Plattenzugriff. Die Rückgabe ist nach Pfad sortiert,
// damit die abgeleiteten Stream-Indizes über mehrere Requests stabil bleiben.
func Match(videoPath string, names []string) []Sub {
	dir := filepath.Dir(videoPath)
	name := filepath.Base(videoPath)
	stem := strings.TrimSuffix(name, filepath.Ext(name))
	if stem == "" {
		return nil
	}
	// Vergleich case-insensitiv: bei Groß-/Kleinschreibungs-Abweichungen im
	// Sprachkürzel (`Film.DE.srt`) soll die Datei trotzdem gefunden werden.
	lowerStem := strings.ToLower(stem)
	out := make([]Sub, 0, 4)
	for _, fn := range names {
		ext := strings.ToLower(filepath.Ext(fn))
		if !Exts[ext] {
			continue
		}
		base := strings.ToLower(strings.TrimSuffix(fn, filepath.Ext(fn)))
		if base != lowerStem && !strings.HasPrefix(base, lowerStem+".") {
			continue
		}
		sc := Sub{Path: filepath.Join(dir, fn), Ext: ext}
		// Nur der Teil NACH dem Videonamen trägt Sprache/Zusätze. Der Stamm
		// selbst enthält bei Release-Namen reichlich Punkte, die hier nichts
		// zu suchen haben.
		//
		// ⚠ JEDES Token dahinter muss erkannt sein (Sprache oder bekannter
		// Zusatz), sonst wird die Datei verworfen. Ohne diese Strenge greift ein
		// reiner Präfix-Vergleich in flachen Ordnern zu weit: `Film.2.de.vtt`
		// gehört zu `Film.2.mkv`, beginnt aber ebenfalls mit `Film.` und würde
		// sonst zusätzlich bei `Film.mkv` auftauchen.
		unknownToken := false
		rest := strings.TrimPrefix(base, lowerStem)
		for _, tok := range strings.Split(strings.Trim(rest, "."), ".") {
			if tok == "" {
				continue
			}
			if code := NormalizeLang(tok); code != "" && sc.Language == "" {
				sc.Language = code
				continue
			}
			if tok == "forced" {
				sc.Forced = true
				continue
			}
			if flagTokens[tok] {
				sc.Notes = append(sc.Notes, tok)
				continue
			}
			unknownToken = true
			break
		}
		if unknownToken {
			continue
		}
		out = append(out, sc)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out
}

// index ist der gespeicherte Stand je Item (Spalte items.subtitle_files).
type index struct {
	Video string   `json:"video"`
	Files []string `json:"files"`
}

// Encode kodiert die zu videoPath gefundenen Dateien für die Datenbank.
func Encode(videoPath string, subs []Sub) string {
	ix := index{Video: filepath.Base(videoPath), Files: []string{}}
	for _, s := range subs {
		ix.Files = append(ix.Files, filepath.Base(s.Path))
	}
	raw, _ := json.Marshal(ix)
	return string(raw)
}

// Decode liefert den gespeicherten Stand ohne Plattenzugriff. ok=false, wenn
// noch nichts erfasst ist oder das Video inzwischen anders heißt.
func Decode(videoPath, raw string) (subs []Sub, ok bool) {
	var ix index
	if raw == "" || json.Unmarshal([]byte(raw), &ix) != nil || ix.Video != filepath.Base(videoPath) {
		return nil, false
	}
	return Match(videoPath, ix.Files), true
}
