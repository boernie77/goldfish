package store

import (
	"testing"

	"github.com/boernie77/goldfish/internal/model"
)

// InPlaylist-Filter und Kachel-Markierung dürfen nur die eigenen Playlists
// sehen — auch für Admins zählt eine fremde Playlist nicht.
func TestInPlaylistFilterAndMembershipAreUserScoped(t *testing.T) {
	s := newTestStore(t)
	ownerID, _ := s.CreateUser("Owner", "pw123456", false)
	adminID, _ := s.CreateUser("Admin", "pw123456", true)
	lib, err := s.CreateLibrary("Lib", t.TempDir(), model.KindPrivate)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetUserLibraryAccess(ownerID, []int64{lib}); err != nil {
		t.Fatal(err)
	}
	mkItem := func(name string) int64 {
		it := &model.Item{LibraryID: lib, Path: "/tmp/x/" + name, RelPath: name, Title: name, Container: "mkv"}
		if err := s.UpsertItem(it); err != nil {
			t.Fatal(err)
		}
		var id int64
		if err := s.db.QueryRow(`SELECT id FROM items WHERE path = ?`, it.Path).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	listed := mkItem("drin.mp4")
	free := mkItem("frei.mp4")
	pl, err := s.CreatePlaylist(ownerID, "Meine", "video")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.AddToPlaylist(pl, listed); err != nil {
		t.Fatal(err)
	}

	ids := func(userID int64, admin bool, mode string) []int64 {
		items, err := s.ListItems(ItemFilter{LibraryID: lib, UserID: userID, IsAdmin: admin, InPlaylist: mode, Sort: "title"})
		if err != nil {
			t.Fatal(err)
		}
		out := []int64{}
		for _, it := range items {
			out = append(out, it.ID)
		}
		return out
	}
	if got := ids(ownerID, false, "yes"); len(got) != 1 || got[0] != listed {
		t.Errorf("yes: %v", got)
	}
	if got := ids(ownerID, false, "no"); len(got) != 1 || got[0] != free {
		t.Errorf("no: %v", got)
	}
	if got := ids(adminID, true, "yes"); len(got) != 0 {
		t.Errorf("Admin sieht fremde Playlist: %v", got)
	}

	m, err := s.PlaylistMembership(ownerID, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(m) != 1 || len(m[listed]) != 1 || m[listed][0] != "Meine" {
		t.Errorf("membership: %v", m)
	}
	if m, _ = s.PlaylistMembership(adminID, true); len(m) != 0 {
		t.Errorf("Admin-Membership enthält Fremdes: %v", m)
	}
}
