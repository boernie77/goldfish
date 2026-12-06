package store

import (
	"testing"

	"github.com/boernie77/goldfish/internal/model"
)

func TestSearchFoldersMatchesFolderNamesNotFiles(t *testing.T) {
	s := newTestStore(t)
	lib, err := s.CreateLibrary("Privat", t.TempDir(), model.KindPrivate)
	if err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"Urlaub/Strand/a.jpg", "Urlaub/Strand/b.jpg", "Urlaub/Berge/Strandhütte.jpg", "Familie/c.jpg"} {
		if err := s.UpsertImage(&model.Image{LibraryID: lib, Path: "/x/" + rel, RelPath: rel, Title: rel}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.SearchFolders(lib, "", "strand", 50)
	if err != nil {
		t.Fatal(err)
	}
	// Nur der Ordner „Strand" — Dateiname „Strandhütte.jpg" zählt nicht.
	if len(got) != 1 || got[0].Name != "Urlaub/Strand" || got[0].ImageCount != 2 || !got[0].Drilldown {
		t.Fatalf("unerwartet: %+v", got)
	}
	// Innerhalb von Urlaub/Berge gibt es keinen passenden Ordner.
	got, _ = s.SearchFolders(lib, "Urlaub/Berge", "strand", 50)
	if len(got) != 0 {
		t.Fatalf("erwartet leer: %+v", got)
	}
}
