package store

import (
	"fmt"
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

func TestImageListingQueries(t *testing.T) {
	s := newTestStore(t)
	lib, err := s.CreateLibrary("Privat", t.TempDir(), model.KindPrivate)
	if err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"root.jpg", "A/1.jpg", "A/2.jpg", "A/B/3.jpg", "A/B/C/4.jpg", "A0/5.jpg", "Ab/6.jpg", "Z/7.jpg"} {
		if err := s.UpsertImage(&model.Image{LibraryID: lib, Path: "/x/" + rel, RelPath: rel, Title: rel}); err != nil {
			t.Fatal(err)
		}
	}
	names := func(ims []model.Image) []string {
		var o []string
		for _, i := range ims {
			o = append(o, i.RelPath)
		}
		return o
	}
	cases := map[string][]string{
		"":    {"root.jpg"},
		"A":   {"A/1.jpg", "A/2.jpg"},
		"A/B": {"A/B/3.jpg"},
		"Z":   {"Z/7.jpg"},
		"A0":  {"A0/5.jpg"},
	}
	for folder, want := range cases {
		got, err := s.ListImagesInFolder(lib, folder)
		if err != nil {
			t.Fatal(err)
		}
		if g := names(got); len(g) != len(want) || (len(g) > 0 && g[0] != want[0]) {
			t.Errorf("ListImagesInFolder(%q) = %v, want %v", folder, g, want)
		}
	}
	type sf struct {
		n string
		c int
	}
	sub := map[string][]sf{
		"":    {{"A", 4}, {"A0", 1}, {"Ab", 1}, {"Z", 1}},
		"A":   {{"A/B", 2}},
		"A/B": {{"A/B/C", 1}},
	}
	for parent, want := range sub {
		got, err := s.ImageSubfolders(lib, parent)
		if err != nil {
			t.Fatal(err)
		}
		if len(got) != len(want) {
			t.Fatalf("ImageSubfolders(%q) = %+v, want %v", parent, got, want)
		}
		for i := range want {
			if got[i].Name != want[i].n || got[i].ImageCount != want[i].c || got[i].ThumbImageID == 0 {
				t.Errorf("ImageSubfolders(%q)[%d] = %+v, want %v", parent, i, got[i], want[i])
			}
		}
	}
}

func TestStrSortCaseInsensitiveStable(t *testing.T) {
	xs := []string{"b", "A", "a", "C", "B", "ä", "Z"}
	strSort(xs)
	want := []string{"A", "a", "b", "B", "C", "Z", "ä"}
	for i := range want {
		if xs[i] != want[i] {
			t.Fatalf("strSort = %v, want %v", xs, want)
		}
	}
	big := make([]string, 5000)
	for i := range big {
		big[i] = fmt.Sprintf("Ordner %05d", (i*7919)%5000)
	}
	strSort(big)
	for i := 1; i < len(big); i++ {
		if big[i-1] > big[i] {
			t.Fatalf("nicht sortiert bei %d", i)
		}
	}
}

func TestGetMetadataBatch(t *testing.T) {
	s := newTestStore(t)
	var ids []int64
	for i := 0; i < 1200; i++ { // mehr als ein 500er-Block
		var id int64
		if err := s.db.QueryRow(`INSERT INTO metadata(tmdb_type, tmdb_id, title) VALUES('tv', ?, ?) RETURNING id`, 1000+i, fmt.Sprintf("Show %d", i)).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	got, err := s.GetMetadataBatch(append(ids, 999999))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1200 {
		t.Fatalf("len = %d, want 1200", len(got))
	}
	for i, id := range ids {
		if m := got[id]; m == nil || m.Title != fmt.Sprintf("Show %d", i) {
			t.Fatalf("id %d: %+v", id, m)
		}
	}
	if got[999999] != nil {
		t.Fatal("unbekannte ID darf nicht auftauchen")
	}
}

func TestSearchFoldersSeparatorsAccentsAndAlias(t *testing.T) {
	s := newTestStore(t)
	lib, err := s.CreateLibrary("Privat", t.TempDir(), model.KindPrivate)
	if err != nil {
		t.Fatal(err)
	}
	for _, rel := range []string{"X/Urlaub_2020.Se\u00f1or/a.jpg", "Extern/Strand/b.jpg"} {
		if err := s.UpsertImage(&model.Image{LibraryID: lib, Path: "/x/" + rel, RelPath: rel, Title: rel}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.SearchFolders(lib, "", "senor urlaub", 50)
	if err != nil || len(got) != 1 || got[0].Name != "X/Urlaub_2020.Se\u00f1or" {
		t.Fatalf("unerwartet: %+v %v", got, err)
	}
	if err := s.SetFolderAlias(lib, "Extern", "Bilder"); err != nil {
		t.Fatal(err)
	}
	got, err = s.SearchFolders(lib, "Bilder", "strand", 50)
	if err != nil || len(got) != 1 || got[0].Name != "Bilder/Extern/Strand" {
		t.Fatalf("Alias: %+v %v", got, err)
	}
}
