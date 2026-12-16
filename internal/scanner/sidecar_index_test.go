package scanner

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/boernie77/goldfish/internal/model"
	"github.com/boernie77/goldfish/internal/sidecar"
	"github.com/boernie77/goldfish/internal/store"
)

// Auch ein unverändertes (übersprungenes) Video bekommt eine nachträglich
// hinzugelegte Untertiteldatei beim nächsten Scan.
func TestScanIndexesSidecarSubtitles(t *testing.T) {
	root := t.TempDir()
	video := filepath.Join(root, "Film.mkv")
	if err := os.WriteFile(video, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	s, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	libID, err := s.CreateLibrary("L", root, model.KindMovies)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(video)
	if err != nil {
		t.Fatal(err)
	}
	it := &model.Item{LibraryID: libID, Path: video, RelPath: "Film.mkv", Title: "Film", ModTime: info.ModTime()}
	if err := s.UpsertItem(it); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "Film.de.srt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	lib, err := s.GetLibrary(libID)
	if err != nil {
		t.Fatal(err)
	}
	if err := New(s, t.TempDir()).run(context.Background(), *lib, false, "", false); err != nil {
		t.Fatal(err)
	}
	id, _ := s.ItemIDByPath(video)
	raw, err := s.SubtitleIndex(id)
	if err != nil {
		t.Fatal(err)
	}
	subs, ok := sidecar.Decode(video, raw)
	if !ok || len(subs) != 1 {
		t.Fatalf("Index: ok=%v raw=%q", ok, raw)
	}
}
