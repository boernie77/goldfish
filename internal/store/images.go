// images.go -- Bilddateien in Bibliotheken mit images_enabled (Tabelle `images`).
// Bewusst getrennt von `items`: so sehen Zufall, Statistik, Trickplay, Untertitel,
// Dubletten usw. nie Bilder.
package store

import (
	"database/sql"
	"sort"
	"strings"
	"time"

	"github.com/boernie77/goldfish/internal/model"
)

// ImageFolder ist ein direkter Unterordner mit Bildern (analog Folder für Videos).
type ImageFolder struct {
	Name         string `json:"name"` // voller relativer Pfad
	ImageCount   int    `json:"imageCount"`
	ThumbImageID int64  `json:"thumbImageId"`
	AddedAt      string `json:"addedAt,omitempty"`
}

// ImageModTime liefert die gespeicherte mtime eines Bildes (für inkrementelle Scans).
func (s *Store) ImageModTime(path string) (time.Time, bool, error) {
	var mt sql.NullTime
	err := s.db.QueryRow(`SELECT mod_time FROM images WHERE path = ?`, path).Scan(&mt)
	if err == sql.ErrNoRows {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, err
	}
	return mt.Time, true, nil
}

// UpsertImage legt ein Bild an oder aktualisiert es (Schlüssel: path).
func (s *Store) UpsertImage(im *model.Image) error {
	_, err := s.db.Exec(`INSERT INTO images (library_id, path, rel_path, title, width, height, size_bytes, mod_time)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(path) DO UPDATE SET library_id=excluded.library_id, rel_path=excluded.rel_path,
			title=excluded.title, width=excluded.width, height=excluded.height,
			size_bytes=excluded.size_bytes, mod_time=excluded.mod_time`,
		im.LibraryID, im.Path, im.RelPath, im.Title, im.Width, im.Height, im.SizeBytes, im.ModTime)
	return err
}

// GetImage liefert ein Bild samt Disk-Pfad (Path ist nicht in der JSON-Ausgabe).
func (s *Store) GetImage(id int64) (*model.Image, error) {
	var im model.Image
	var mt, added sql.NullTime
	err := s.db.QueryRow(`SELECT id, library_id, path, rel_path, title, width, height, size_bytes, mod_time, added_at
		FROM images WHERE id = ?`, id).
		Scan(&im.ID, &im.LibraryID, &im.Path, &im.RelPath, &im.Title, &im.Width, &im.Height, &im.SizeBytes, &mt, &added)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	im.ModTime, im.AddedAt = mt.Time, added.Time
	return &im, nil
}

// imageDir liefert den Ordner eines rel_path ("" = Bibliotheks-Root).
func imageDir(rel string) string {
	if i := strings.LastIndex(rel, "/"); i >= 0 {
		return rel[:i]
	}
	return ""
}

// folderRange liefert die Index-Grenzen für „alle rel_path unterhalb von folder":
// rel_path >= folder+"/" AND rel_path < folder+"0" ('0' folgt in ASCII/UTF-8 direkt
// auf '/'). So nutzt SQLite idx_images_lib_rel statt die ganze Bibliothek zu lesen.
func folderRange(folder string) (lo, hi string) {
	return folder + "/", folder + "0"
}

// ListImagesInFolder liefert die Bilder, die DIREKT in folder liegen ("" = Root),
// natürlich sortiert nach Dateiname. Filter und Teilbaum-Grenzen laufen in SQLite
// (vorher: ALLE Bilder der Bibliothek laden, sortieren und in Go aussortieren —
// bei großen Bildbeständen mehrere Sekunden pro Ordner-Klick).
func (s *Store) ListImagesInFolder(libraryID int64, folder string) ([]model.Image, error) {
	q := `SELECT id, library_id, rel_path, title, width, height, size_bytes, mod_time, added_at
		FROM images WHERE library_id = ?`
	args := []any{libraryID}
	if folder == "" {
		q += ` AND instr(rel_path, '/') = 0`
	} else {
		lo, hi := folderRange(folder)
		q += ` AND rel_path >= ? AND rel_path < ? AND instr(substr(rel_path, ?), '/') = 0`
		args = append(args, lo, hi, len(lo)+1)
	}
	q += ` ORDER BY title COLLATE NATSORT, id`
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []model.Image{}
	for rows.Next() {
		var im model.Image
		var mt, added sql.NullTime
		if err := rows.Scan(&im.ID, &im.LibraryID, &im.RelPath, &im.Title, &im.Width, &im.Height, &im.SizeBytes, &mt, &added); err != nil {
			return nil, err
		}
		im.ModTime, im.AddedAt = mt.Time, added.Time
		out = append(out, im)
	}
	return out, rows.Err()
}

// ImageSubfolders listet die direkten Unterordner von parent ("" = Root), in denen
// (auch tiefer) Bilder liegen — für Ordner, die KEIN Video enthalten und deshalb
// von der Item-Ordnerliste nicht erfasst werden. Aggregation (Anzahl, jüngstes
// added_at, Vorschaubild) läuft komplett in SQLite.
func (s *Store) ImageSubfolders(libraryID int64, parent string) ([]ImageFolder, error) {
	prefix := ""
	q := `SELECT seg, COUNT(*), MIN(id), MAX(added_at) FROM (
			SELECT substr(rest, 1, instr(rest, '/') - 1) AS seg, id, added_at FROM (
				SELECT substr(rel_path, ?) AS rest, id, added_at FROM images
				WHERE library_id = ?`
	args := []any{1, libraryID}
	if parent != "" {
		prefix = parent + "/"
		lo, hi := folderRange(parent)
		q += ` AND rel_path >= ? AND rel_path < ?`
		args[0] = len(prefix) + 1
		args = append(args, lo, hi)
	}
	q += `) WHERE instr(rest, '/') > 1) GROUP BY seg`
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []ImageFolder
	for rows.Next() {
		var seg string
		var f ImageFolder
		var added sql.NullString
		if err := rows.Scan(&seg, &f.ImageCount, &f.ThumbImageID, &added); err != nil {
			return nil, err
		}
		f.Name = prefix + seg
		if added.Valid {
			f.AddedAt = added.String
		}
		out = append(out, f)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// DeleteImagesNotInSet entfernt Bilder, die nicht mehr auf der Platte liegen.
// folder="" = ganze Bibliothek, sonst nur unterhalb von folder. Pfade unter
// `spare` (Scan-Ausschlüsse, werden nie gewalkt) bleiben erhalten.
func (s *Store) DeleteImagesNotInSet(libraryID int64, folder string, keep map[string]struct{}, spare []string) (int, error) {
	rows, err := s.db.Query(`SELECT id, path, rel_path FROM images WHERE library_id = ?`, libraryID)
	if err != nil {
		return 0, err
	}
	var del []int64
	for rows.Next() {
		var id int64
		var p, rel string
		if err := rows.Scan(&id, &p, &rel); err != nil {
			_ = rows.Close()
			return 0, err
		}
		if folder != "" && rel != folder && !strings.HasPrefix(rel, folder+"/") {
			continue
		}
		if _, ok := keep[p]; ok {
			continue
		}
		if len(spare) > 0 && IsRelPathExcluded(rel, spare) {
			continue
		}
		del = append(del, id)
	}
	_ = rows.Close()
	for _, id := range del {
		if _, err := s.db.Exec(`DELETE FROM images WHERE id = ?`, id); err != nil {
			return 0, err
		}
	}
	return len(del), nil
}

// CountImages zählt die Bilder einer Bibliothek.
func (s *Store) CountImages(libraryID int64) (int, error) {
	var n int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM images WHERE library_id = ?`, libraryID).Scan(&n)
	return n, err
}

// ImagesUnderFolder liefert alle Bilder unterhalb von folder (rekursiv), samt Disk-Pfad.
func (s *Store) ImagesUnderFolder(libraryID int64, folder string) ([]model.Image, error) {
	rows, err := s.db.Query(`SELECT id, library_id, path, rel_path, title, size_bytes FROM images
		WHERE library_id = ? AND rel_path LIKE ? ESCAPE '\' ORDER BY rel_path`, libraryID, escapeLike(folder)+"/%")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []model.Image
	for rows.Next() {
		var im model.Image
		if err := rows.Scan(&im.ID, &im.LibraryID, &im.Path, &im.RelPath, &im.Title, &im.SizeBytes); err != nil {
			return nil, err
		}
		out = append(out, im)
	}
	return out, rows.Err()
}

// MoveImage schreibt Pfad/Bibliothek eines Bildes nach einem Verschieben auf der Platte um.
func (s *Store) MoveImage(id, libraryID int64, newPath, newRel string) error {
	_, err := s.db.Exec(`UPDATE images SET library_id = ?, path = ?, rel_path = ? WHERE id = ?`, libraryID, newPath, newRel, id)
	return err
}

// DeleteImage entfernt den DB-Eintrag eines Bildes.
func (s *Store) DeleteImage(id int64) error {
	_, err := s.db.Exec(`DELETE FROM images WHERE id = ?`, id)
	return err
}
