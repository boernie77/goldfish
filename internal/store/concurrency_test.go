package store

import (
	"fmt"
	"sync"
	"testing"

	"github.com/boernie77/goldfish/internal/model"
)

// Mehrere Verbindungen: parallele Leser und Schreiber dürfen weder
// „database is locked" liefern noch Daten verlieren.
func TestConcurrentReadersAndWriters(t *testing.T) {
	s := newTestStore(t)
	lib, err := s.CreateLibrary("Privat", t.TempDir(), model.KindPrivate)
	if err != nil {
		t.Fatal(err)
	}
	const writers, perWriter = 4, 150
	var wg sync.WaitGroup
	errs := make(chan error, 64)
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < perWriter; i++ {
				rel := fmt.Sprintf("W%d/%d.jpg", w, i)
				if err := s.UpsertImage(&model.Image{LibraryID: lib, Path: "/x/" + rel, RelPath: rel, Title: rel}); err != nil {
					errs <- fmt.Errorf("write: %w", err)
					return
				}
			}
		}(w)
	}
	for r := 0; r < 6; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 100; i++ {
				if _, err := s.ListImagesInFolder(lib, "W1"); err != nil {
					errs <- fmt.Errorf("read: %w", err)
					return
				}
				if _, err := s.ImageSubfolders(lib, ""); err != nil {
					errs <- fmt.Errorf("subfolders: %w", err)
					return
				}
			}
		}()
	}
	// Transaktionen (lesen, dann schreiben) parallel zu den Schreibern.
	for x := 0; x < 3; x++ {
		wg.Add(1)
		go func(x int) {
			defer wg.Done()
			for i := 0; i < 30; i++ {
				tx, err := s.db.Begin()
				if err != nil {
					errs <- fmt.Errorf("begin: %w", err)
					return
				}
				var n int
				if err := tx.QueryRow(`SELECT COUNT(*) FROM images`).Scan(&n); err != nil {
					_ = tx.Rollback()
					errs <- fmt.Errorf("tx read: %w", err)
					return
				}
				if _, err := tx.Exec(`INSERT INTO images(library_id, path, rel_path, title) VALUES(?,?,?,?)`,
					lib, fmt.Sprintf("/t/%d/%d", x, i), fmt.Sprintf("T%d/%d.jpg", x, i), "t"); err != nil {
					_ = tx.Rollback()
					errs <- fmt.Errorf("tx write: %w", err)
					return
				}
				if err := tx.Commit(); err != nil {
					errs <- fmt.Errorf("commit: %w", err)
					return
				}
			}
		}(x)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	var total int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM images`).Scan(&total); err != nil {
		t.Fatal(err)
	}
	if want := writers*perWriter + 3*30; total != want {
		t.Fatalf("images = %d, want %d", total, want)
	}
}

func TestDBConnCountEnvOverride(t *testing.T) {
	t.Setenv("GOLDFISH_DB_CONNS", "1")
	if dbConnCount() != 1 {
		t.Fatal("GOLDFISH_DB_CONNS=1 muss den Pool auf 1 setzen")
	}
	t.Setenv("GOLDFISH_DB_CONNS", "")
	if dbConnCount() != defaultDBConns {
		t.Fatal("Default erwartet")
	}
}
