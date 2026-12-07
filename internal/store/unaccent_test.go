package store

import (
	"sync"
	"testing"
)

func TestUnaccent(t *testing.T) {
	cases := map[string]string{
		"Señorita": "Senorita", "Café Ölçü": "Cafe Olcu", "plain ASCII 123": "plain ASCII 123", "": "",
	}
	for in, want := range cases {
		if got := unaccent(in); got != want {
			t.Errorf("unaccent(%q) = %q, want %q", in, got, want)
		}
	}
}

// Regression: der frühere gemeinsame Transformer stürzte bei parallelen Aufrufen
// (mehrere DB-Verbindungen) mit „index out of range" ab. Mit -race laufen lassen.
func TestUnaccentConcurrent(t *testing.T) {
	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 2000; i++ {
				if got := unaccent("Señorita Ölçü Café"); got != "Senorita Olcu Cafe" {
					t.Errorf("falsches Ergebnis: %q", got)
					return
				}
			}
		}()
	}
	wg.Wait()
}
