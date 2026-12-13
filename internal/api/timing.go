package api

import (
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"
)

// phaseTimer misst die Abschnitte eines Wiedergabe-Starts und schreibt sie als
// eine "[timing]"-Zeile ins Log. Anlass (2026-12-13): Videowechsel dauerten
// teils viele Sekunden, ohne dass zu sehen war, wo die Zeit bleibt.
type phaseTimer struct {
	start, last time.Time
	parts       []string
}

func newPhaseTimer() *phaseTimer {
	now := time.Now()
	return &phaseTimer{start: now, last: now}
}

// Mark beendet den laufenden Abschnitt unter dem angegebenen Namen.
func (t *phaseTimer) Mark(name string) {
	now := time.Now()
	t.parts = append(t.parts, fmt.Sprintf("%s=%dms", name, now.Sub(t.last).Milliseconds()))
	t.last = now
}

// Log schreibt Gesamtzeit und Abschnitte.
func (t *phaseTimer) Log(what string, itemID int64) {
	log.Printf("[timing] %s item=%d gesamt=%dms %s", what, itemID,
		time.Since(t.start).Milliseconds(), strings.Join(t.parts, " "))
}

// slowRequestThreshold: ab dieser Dauer wird eine API-Anfrage protokolliert.
const slowRequestThreshold = 700 * time.Millisecond

// logSlowRequests schreibt langsame API-Anfragen ins Log (z. B. beim
// Bibliothekswechsel). Datei-Auslieferungen sind ausgenommen, deren Dauer
// hängt am Abspielen bzw. an der Leitung des Clients.
func logSlowRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if !strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/api/stream/") ||
			strings.HasPrefix(p, "/api/download/") || strings.HasPrefix(p, "/api/transcode/") {
			next.ServeHTTP(w, r)
			return
		}
		start := time.Now()
		next.ServeHTTP(w, r)
		if d := time.Since(start); d >= slowRequestThreshold {
			q := r.URL.Query()
			q.Del("session") // Anmelde-Token nie ins Log
			log.Printf("[timing] anfrage %s %s?%s dauer=%dms", r.Method, p, q.Encode(), d.Milliseconds())
		}
	})
}
