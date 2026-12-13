package api

import (
	"fmt"
	"log"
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
