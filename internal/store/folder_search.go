package store

import (
	"strings"
)

// SearchFolders findet Ordner, deren NAME (letztes Pfadsegment) q enthält — im
// Ordner parent ("" = Bibliothek) samt allen Unterordnern, Groß-/Kleinschreibung
// egal, Akzente ebenso; ".", "_" und "-" zählen als Leerzeichen, mehrere Wörter
// müssen alle im Namen vorkommen. Anzeige-Verschiebungen (folder_alias) gelten:
// gesucht wird im angezeigten Baum. Zählt Videos und Bilder darunter; Name ist der volle relative Pfad.
// Für die Suche in Bibliotheken mit „🖼 Bilder": gesucht werden Ordner, keine
// einzelnen Bilder. Maximal limit Treffer.
func (s *Store) SearchFolders(libraryID int64, parent, q string, limit int) ([]Folder, error) {
	terms := strings.Fields(searchNorm(q))
	if len(terms) == 0 {
		return []Folder{}, nil
	}
	aliases, err := s.ListFolderAliases(libraryID)
	if err != nil {
		return nil, err
	}
	prefix := ""
	if parent != "" {
		prefix = parent + "/"
	}
	type acc struct {
		items, images int
		thumbItem     int64
		thumbImage    int64
		addedAt       string
	}
	byDir := map[string]*acc{}
	var order []string
	scan := func(query string, isImage bool) error {
		like := escapeLike(prefix) + "%"
		if len(aliases) > 0 {
			like = "%" // verschobene Ordner liegen physisch außerhalb von parent
		}
		rows, err := s.db.Query(query, libraryID, like)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var rp string
			var id int64
			var hasThumb int
			var added *string
			if err := rows.Scan(&rp, &id, &hasThumb, &added); err != nil {
				return err
			}
			rp = displayPath(aliases, rp)
			if !strings.HasPrefix(rp, prefix) {
				continue
			}
			rest := rp[len(prefix):]
			segs := strings.Split(rest, "/")
			dir := ""
			for i := 0; i < len(segs)-1; i++ { // letztes Segment = Dateiname
				dir += segs[i]
				if containsAll(searchNorm(segs[i]), terms) {
					full := prefix + dir
					a := byDir[full]
					if a == nil {
						a = &acc{}
						byDir[full] = a
						order = append(order, full)
					}
					if isImage {
						a.images++
						if a.thumbImage == 0 {
							a.thumbImage = id
						}
					} else {
						a.items++
						if hasThumb == 1 && a.thumbItem == 0 {
							a.thumbItem = id
						}
					}
					if added != nil && *added > a.addedAt {
						a.addedAt = *added
					}
				}
				dir += "/"
			}
		}
		return rows.Err()
	}
	if err := scan(`SELECT rel_path, id, has_thumb, CAST(added_at AS TEXT) FROM items
		WHERE library_id = ? AND rel_path LIKE ? ESCAPE '\'`, false); err != nil {
		return nil, err
	}
	if err := scan(`SELECT rel_path, id, 0, CAST(added_at AS TEXT) FROM images
		WHERE library_id = ? AND rel_path LIKE ? ESCAPE '\'`, true); err != nil {
		return nil, err
	}
	strSort(order)
	if len(order) > limit {
		order = order[:limit]
	}
	out := make([]Folder, 0, len(order))
	for _, d := range order {
		a := byDir[d]
		out = append(out, Folder{
			Name: d, ItemCount: a.items, ImageCount: a.images,
			ThumbItemID: a.thumbItem, ThumbImageID: a.thumbImage, AddedAt: a.addedAt,
		})
	}
	out, err = s.annotateDrilldown(libraryID, out)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if out[i].ItemCount == 0 {
			out[i].Drilldown = true // reine Bild-Ordner: Klick zeigt Unterordner + Bilder
		}
	}
	return out, nil
}

// searchNorm vereinheitlicht Ordnernamen und Suchbegriff für den Vergleich.
func searchNorm(s string) string {
	return strings.NewReplacer(".", " ", "_", " ", "-", " ").Replace(strings.ToLower(unaccent(s)))
}

func containsAll(s string, terms []string) bool {
	for _, t := range terms {
		if !strings.Contains(s, t) {
			return false
		}
	}
	return true
}

// displayPath ist die Umkehrung von ResolveAlias: echter rel_path → angezeigter
// Pfad. Der längste passende Ordner gewinnt.
func displayPath(aliases []FolderAlias, p string) string {
	best := -1
	for i, a := range aliases {
		if strings.HasPrefix(p, a.Folder+"/") && (best < 0 || len(a.Folder) > len(aliases[best].Folder)) {
			best = i
		}
	}
	if best < 0 {
		return p
	}
	return aliases[best].Virtual() + p[len(aliases[best].Folder):]
}
