package store

import (
	"database/sql/driver"
	"sync"
	"unicode"

	"golang.org/x/text/runes"
	"golang.org/x/text/transform"
	"golang.org/x/text/unicode/norm"
	sqlite "modernc.org/sqlite"
)

// unaccentTransformers: Pool von Transformern. Ein transform.Transformer
// (transform.Chain) hat internen Zustand und ist NICHT goroutinensicher. Seit dem
// Verbindungspool (1.6.31) ruft SQLite UNACCENT aus mehreren Verbindungen
// gleichzeitig auf — ein einzelner gemeinsamer Transformer führte zu
// „panic: index out of range" in der Zufalls-Abfrage (Server-Log 2026-12-07).
// Jede Goroutine nimmt sich deshalb einen eigenen aus dem Pool.
//
// Der Transformer zerlegt zuerst in Basiszeichen + Kombinationszeichen (NFD,
// z.B. "é" -> "e" + U+0301 COMBINING ACUTE ACCENT), entfernt dann alle Zeichen der
// Unicode-Kategorie Mn ("nonspacing mark") und fügt den Rest wieder zusammen
// (NFC). "é"/"ñ"/"ö"/… werden so auf "e"/"n"/"o" abgebildet.
var unaccentTransformers = sync.Pool{
	New: func() any {
		return transform.Chain(norm.NFD, runes.Remove(runes.In(unicode.Mn)), norm.NFC)
	},
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

// unaccent macht die Suche tolerant gegenüber diakritischen Zeichen
// (User-Wunsch: "Señorita" soll auch mit "senorita" gefunden werden, gilt
// für Titel/Künstler/Album/Cast-Namen). Scheitert die Transformation
// (ungültiges UTF-8), wird der Originalstring unverändert zurückgegeben —
// dann greift wenigstens noch die normale LIKE-Suche. Reiner ASCII-Text hat
// keine Akzente und kommt ohne Transformation zurück (schneller Pfad).
// Goroutinensicher.
func unaccent(s string) string {
	if isASCII(s) {
		return s
	}
	t := unaccentTransformers.Get().(transform.Transformer)
	defer unaccentTransformers.Put(t)
	result, _, err := transform.String(t, s)
	if err != nil {
		return s
	}
	return result
}

var registerUnaccentOnce sync.Once

// registerUnaccentFunction registriert UNACCENT(x) als SQLite-Skalarfunktion,
// analog zu registerNaturalCollation() für COLLATE NATSORT — einmal pro
// Prozess, danach in jeder Query nutzbar. Nur auf TEXT-Spalten sinnvoll;
// NULL/keine Strings kommen unverändert durch.
func registerUnaccentFunction() {
	registerUnaccentOnce.Do(func() {
		sqlite.MustRegisterDeterministicScalarFunction(
			"UNACCENT",
			1,
			func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
				s, ok := args[0].(string)
				if !ok {
					return args[0], nil
				}
				return unaccent(s), nil
			},
		)
	})
}
