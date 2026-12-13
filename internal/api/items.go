package api

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/boernie77/goldfish/internal/model"
	"github.com/boernie77/goldfish/internal/nfo"
	"github.com/boernie77/goldfish/internal/store"
)

// suspiciousMatches: Items, deren TMDB-Zuordnung wahrscheinlich nicht zum
// Ordnernamen passt (der User nannte das „geratene" Zuordnungen). Heuristik:
// kein Token-Overlap zwischen Top-Level-Folder und Metadata-Titel UND keine
// Jahresübereinstimmung.
// Query: ?libraryId=<optional>
func (s *Server) suspiciousMatches(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeError(w, 401, "nicht angemeldet")
		return
	}
	var libID int64
	if v := r.URL.Query().Get("libraryId"); v != "" {
		libID, _ = strconv.ParseInt(v, 10, 64)
		if libID > 0 && !s.requireLibAccess(w, r, libID) {
			return
		}
	}
	// Sicherheitslücke gefunden 2026-08-22, gleiche Klasse wie ListItems: ohne libraryId-
	// Param griff hier bisher KEINE ACL-Einschränkung (SuspiciousMatches → ListItems mit
	// LibraryID=0). Jetzt automatisch über ListItems' eigene ACL-Sperre abgedeckt (siehe
	// dort) — IsAdmin muss durchgereicht werden, sonst würde ein Admin fälschlich auf seine
	// (meist nicht vorhandenen) user_library_access-Zeilen eingeschränkt.
	items, err := s.Store.SuspiciousMatches(libID, me.ID, me.IsAdmin)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if items == nil {
		items = []model.Item{}
	}
	writeJSON(w, 200, items)
}

// similarNames: Fast-Duplikate in der Library {id} (optional auf ?folder=<rel>
// inkl. Unterbaum beschränkt) — Dateiname zu ≥ ?threshold (0..1, Default 0.9)
// identisch (nach Normalisierung: klein, ohne Endung, ohne " (N)"), UND exakt
// gleiche Auflösung, UND Laufzeit ±1 s. Jedes Item trägt `dupeOtherPaths` mit
// den rel_path(s) seiner Fast-Zwillinge. Fängt Fälle wie `film.mp4` vs
// `film (2).mp4` oder `film.wmv` vs `film.mp4`, die der strenge „Duplikate"-
// und der „Datei in anderem Ordner"-Filter nicht sehen.
func (s *Server) similarNames(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeError(w, 401, "nicht angemeldet")
		return
	}
	libID, err := pathInt(r, "id")
	if err != nil || libID <= 0 {
		writeError(w, 400, "ungültige Library-id")
		return
	}
	if !s.requireLibAccess(w, r, libID) {
		return
	}
	threshold := 0.9
	if v := r.URL.Query().Get("threshold"); v != "" {
		if n, e := strconv.ParseFloat(v, 64); e == nil && n > 0 {
			threshold = n
		}
	}
	items, err := s.Store.SimilarNameDupes(libID, me.ID, me.IsAdmin, r.URL.Query().Get("folder"), threshold)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if items == nil {
		items = []model.Item{}
	}
	writeJSON(w, 200, items)
}

// writeNFOForItem ist der gemeinsame Helper, der für ein Item die passende
// Kodi-kompatible .nfo schreibt (movie oder episode) und bei Episoden zusätzlich
// die tvshow.nfo im Top-Level-Serienordner anlegt. Kein Pre-Check auf
// metadata_confirmed — der Aufrufer entscheidet ob das NFO geschrieben werden
// soll (automatisch beim Bestätigen, manuell via Button, bulk-retroaktiv).
func (s *Server) writeNFOForItem(it *model.Item) ([]string, error) {
	var written []string
	if it.Metadata == nil {
		return written, nil
	}
	switch it.Metadata.TMDBType {
	case "movie":
		p, err := nfo.WriteMovie(it.Path, it, it.Metadata)
		if err != nil {
			return written, err
		}
		written = append(written, p)
	case "episode":
		var show *model.Metadata
		if it.Metadata.ParentID != 0 {
			show, _ = s.Store.GetMetadata(it.Metadata.ParentID)
		}
		p, err := nfo.WriteEpisode(it.Path, it, it.Metadata, show)
		if err != nil {
			return written, err
		}
		written = append(written, p)
		// tvshow.nfo im Top-Level-Ordner (einmalig pro Serie).
		if show != nil && it.RelPath != "" {
			idx := strings.Index(it.RelPath, "/")
			if idx > 0 {
				libBase := strings.TrimSuffix(it.Path, "/"+it.RelPath)
				showFolder := filepath.Join(libBase, it.RelPath[:idx])
				if p2, err := nfo.WriteTVShow(showFolder, show); err == nil {
					written = append(written, p2)
				}
			}
		}
	}
	return written, nil
}

// writeItemNFO — manueller Button-Endpoint. Erwartet bestätigtes Item.
// Admin-only, pro Item.
func (s *Server) writeItemNFO(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		writeError(w, 400, "ungültige id")
		return
	}
	it, err := s.Store.GetItem(id)
	if err != nil || it == nil {
		writeError(w, 404, "Item nicht gefunden")
		return
	}
	if !it.MetadataConfirmed {
		writeError(w, 400, "Zuordnung muss erst als bestätigt markiert werden (✅ im Detail-Dialog)")
		return
	}
	if it.Metadata == nil {
		writeError(w, 400, "keine TMDB-Zuordnung vorhanden")
		return
	}
	written, err := s.writeNFOForItem(it)
	if err != nil {
		writeError(w, 500, "NFO-Schreibfehler: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"written": written})
}

// writeAllConfirmedNFOs iteriert alle bestätigten Items und schreibt für jedes
// eine NFO. Admin-only. Nützlich für bestehenden Datenbestand, wo der
// Bestätigungs-Status schon gesetzt ist, aber noch keine NFO-Dateien
// existieren.
func (s *Server) writeAllConfirmedNFOs(w http.ResponseWriter, r *http.Request) {
	items, err := s.Store.ListConfirmedItems()
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	var ok, fail int
	var firstErr string
	for _, it := range items {
		if _, err := s.writeNFOForItem(&it); err != nil {
			fail++
			if firstErr == "" {
				firstErr = err.Error()
			}
			continue
		}
		ok++
	}
	writeJSON(w, 200, map[string]any{
		"total":    len(items),
		"ok":       ok,
		"failed":   fail,
		"firstErr": firstErr,
	})
}

// refreshItemMetadata zieht TMDB-Details für die bestehende TMDB-Zuordnung
// eines Items frisch (mit OMDb-Fallback für leere Felder). Die Zuordnung
// (metadata_id, metadata_confirmed) bleibt unverändert. POST /api/items/{id}/refresh-metadata
func (s *Server) refreshItemMetadata(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		writeError(w, 400, "ungültige id")
		return
	}
	it, err := s.Store.GetItem(id)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if it == nil {
		writeError(w, 404, "Item nicht gefunden")
		return
	}
	if s.Enrich == nil {
		writeError(w, 503, "Enricher nicht initialisiert")
		return
	}
	meta, err := s.Enrich.RefreshItemMetadata(r.Context(), it)
	if err != nil {
		writeError(w, 502, err.Error())
		return
	}
	// Wenn das Item bestätigt ist, NFO mit den frischen Daten neu schreiben.
	if it.MetadataConfirmed {
		if it2, _ := s.Store.GetItem(id); it2 != nil {
			_, _ = s.writeNFOForItem(it2)
		}
	}
	writeJSON(w, 200, meta)
}

// startRefreshAllMetadata stößt einen Bulk-Refresh aller Metadaten an.
// Admin-only. Läuft im Hintergrund, Status via /api/enrich/refresh-all-status.
func (s *Server) startRefreshAllMetadata(w http.ResponseWriter, r *http.Request) {
	if s.Enrich == nil {
		writeError(w, 503, "Enricher nicht initialisiert")
		return
	}
	if !s.Enrich.Client().Enabled() {
		writeError(w, 400, "TMDB-Key nicht konfiguriert")
		return
	}
	if !s.Enrich.StartRefreshAllMetadata() {
		writeError(w, 409, "Es läuft bereits ein Bulk-Refresh")
		return
	}
	writeJSON(w, 202, map[string]any{"status": "started"})
}

// refreshAllMetadataStatus liefert den Fortschritt des Bulk-Refresh.
func (s *Server) refreshAllMetadataStatus(w http.ResponseWriter, r *http.Request) {
	if s.Enrich == nil {
		writeError(w, 503, "Enricher nicht initialisiert")
		return
	}
	writeJSON(w, 200, s.Enrich.RefreshAllStatus())
}

// confirmItemMetadata togglet `items.metadata_confirmed` für ein Item.
// Body: {"confirmed": bool}. Bestätigte Items tauchen nicht mehr in der
// „⚠ Verdächtige Zuordnungen"-Liste auf und werden vom Enricher/Unmatch-
// Mechanismus nicht überschrieben.
func (s *Server) confirmItemMetadata(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeError(w, 401, "nicht angemeldet")
		return
	}
	id, err := pathInt(r, "id")
	if err != nil {
		writeError(w, 400, "ungültige id")
		return
	}
	it, err := s.Store.GetItem(id)
	if err != nil || it == nil {
		writeError(w, 404, "Item nicht gefunden")
		return
	}
	if !s.requireLibAccess(w, r, it.LibraryID) {
		return
	}
	var body struct {
		Confirmed bool `json:"confirmed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, 400, "ungültiges JSON")
		return
	}
	if err := s.Store.SetItemMetadataConfirmed(id, body.Confirmed); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	// Beim Bestätigen automatisch NFO schreiben — das hatte der User
	// explizit gewünscht: ✅ impliziert Plex/Jellyfin-kompatibles Sidecar.
	if body.Confirmed {
		it2, _ := s.Store.GetItem(id)
		if it2 != nil {
			_, _ = s.writeNFOForItem(it2)
			// Auto-Rename: nur Filme, nur wenn Setting an. Fehler werden
			// stillschweigend ins Log geschrieben — Confirm bleibt erfolgreich
			// auch wenn Rename fehlschlaegt (User behaelt konsistenten Zustand).
			if s.settingAutoRenameOn() {
				_, _, msg, code := s.executeRename(it2, "auto")
				if code != 0 {
					log.Printf("[auto-rename] item %d: %s", it2.ID, msg)
				}
			}
		}
	}
	_ = s.Store.LogActivity(me.ID, me.Username, "admin", "metadata_confirm", fmt.Sprintf("%q → bestätigt: %v", it.Title, body.Confirmed), deviceLabel(r))
	w.WriteHeader(204)
}

// setItemVariantSplit nimmt ein Item aus der automatischen ×N-Varianten-
// Gruppierung heraus (oder legt es wieder zusammen) — ändert NICHT die
// metadata_id, nur die Anzeige. Admin-only, analog zu Merge/Move: eine
// globale Anzeige-Entscheidung, kein pro-User-Zustand.
// PUT /api/items/{id}/variant-split  {"split": bool}
func (s *Server) setItemVariantSplit(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		writeError(w, 400, "ungültige id")
		return
	}
	it, err := s.Store.GetItem(id)
	if err != nil || it == nil {
		writeError(w, 404, "Item nicht gefunden")
		return
	}
	if !s.requireLibAccess(w, r, it.LibraryID) {
		return
	}
	var body struct {
		Split bool `json:"split"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, 400, "ungültiges JSON")
		return
	}
	if err := s.Store.SetItemVariantSplit(id, body.Split); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	w.WriteHeader(204)
}

// searchItemsByPath: Admin-Diagnose-Endpunkt. Sucht in rel_path + path
// (Dateiname/Ordnerpfad), um falsch zugeordnete Items zu finden, die im
// normalen Titel-Search nicht auftauchen (z.B. weil TMDB sie einem völlig
// anderen Film zugeordnet hat).
func (s *Server) searchItemsByPath(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	if len(q) < 2 {
		writeJSON(w, 200, []any{})
		return
	}
	items, err := s.Store.SearchItemsByPath(q, 200)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if items == nil {
		items = []model.Item{}
	}
	writeJSON(w, 200, items)
}

func parseDate(v string) time.Time {
	if v == "" {
		return time.Time{}
	}
	for _, l := range []string{"2006-01-02", time.RFC3339, "2006-01-02T15:04", "2006-01-02T15:04:05"} {
		if t, err := time.Parse(l, v); err == nil {
			return t
		}
	}
	return time.Time{}
}

func (s *Server) listItems(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeError(w, 401, "nicht angemeldet")
		return
	}
	q := r.URL.Query()
	f := store.ItemFilter{
		Search:          q.Get("search"),
		GenreSearch:     q.Get("genreSearch"),
		Sort:            q.Get("sort"),
		SortDir:         q.Get("dir"),
		DateFrom:        parseDate(q.Get("dateFrom")),
		DateTo:          parseDate(q.Get("dateTo")),
		Folder:          q.Get("folder"),
		Watched:         q.Get("watched"),
		Favorite:        q.Get("favorite"),
		RatingFilter:    q.Get("rating"),
		InPlaylist:      q.Get("inPlaylist"),
		MatchState:      q.Get("match"),
		DupesOnly:       q.Get("duplicates") == "yes",
		FileDupesOnly:   q.Get("fileDuplicates") == "yes",
		Interlaced:      q.Get("interlaced") == "yes",
		TrickplayStatus: q.Get("trickplay"),
		UserID:          me.ID,
		IsAdmin:         me.IsAdmin,
		// searchMode=fuzzy: Titel/Artist/Album-Suche (FTS5, siehe items.go)
		// schließt zusätzlich Präfix-Treffer ein. String statt bool, damit
		// später weitere Modi möglich sind, ohne den Query-Param umzubauen.
		// ⚠ Bewusst KEIN impliziter Fuzzy-Fallback für Clients ohne den
		// Parameter — der Server-Vertrag ist stabil: fehlt "searchMode", gilt
		// exakter Modus. Android/Apple/Linux/FireTV ziehen "searchMode=fuzzy"
		// aktuell noch NICHT (separate, bereits laufende Aufgabe) — bis dahin
		// bekommen sie nur exakte Treffer, kein stiller Server-Default. Ein
		// automatischer Fallback wäre hier der falsche Ort dafür: der geplante
		// Weg ist echte Fuzzy-Kontrolle in der jeweiligen App-UI, nicht ein
		// Server-Verhalten, das sich unter den Apps ändert, ohne dass sie es
		// angefordert haben.
		SearchFuzzy: q.Get("searchMode") == "fuzzy",
	}
	// Sicherheitslücke gefunden 2026-08-22 (User: "beim Benutzer Börnie werden bei der
	// Startseiten-Suche Treffer aus Bibliotheken angezeigt, auf die er gar keinen Zugriff
	// hat") — die eigentliche Library-ACL-Sperre ist jetzt zentral in Store.ListItems
	// (greift auch ohne libraryId-Param). Gleiche Lücke bestand für FSK: `randomItem`
	// setzte MaxAgeRating für Non-Admins längst, hier fehlte es komplett — eine Suche
	// zeigte bisher auch altersbeschränkte Treffer, die der User gar nicht öffnen darf.
	if !me.IsAdmin && me.MaxAgeRating != nil {
		f.MaxAgeRating = *me.MaxAgeRating
	}
	// ⚠ playlistId MUSS auch hier geparst werden, nicht nur in randomItem
	// (Fehler beim Bau von v1.4.6, am Live-Server aufgefallen): ohne das
	// ignorierte die Filter-Ansicht der Playlist-Uebersicht den Parameter
	// stillschweigend und lieferte statt der ~4.500 Playlist-Titel die
	// kompletten 95.000 Items der Bibliothek. Die beiden Handler bauen ihren
	// ItemFilter getrennt auf — wer hier einen Parameter ergaenzt, muss
	// pruefen, ob der andere ihn auch braucht.
	if v := q.Get("playlistId"); v != "" {
		if v == "any" {
			f.AnyPlaylist = true
		} else {
			f.PlaylistID, _ = strconv.ParseInt(v, 10, 64)
		}
	}
	if ids := q["libraryId"]; len(ids) > 0 {
		for _, v := range ids {
			id, _ := strconv.ParseInt(v, 10, 64)
			if id <= 0 {
				continue
			}
			if !s.requireLibAccess(w, r, id) {
				return
			}
			f.LibraryIDs = append(f.LibraryIDs, id)
		}
		// Abwärtskompatibilität: einzelner Wert → LibraryID setzen
		if len(f.LibraryIDs) == 1 {
			f.LibraryID = f.LibraryIDs[0]
			f.LibraryIDs = nil
		}
	}
	// Angezeigter Ordnerpfad (Anzeige-Verschiebung) → echter rel_path-Pfad.
	if f.LibraryID != 0 && f.Folder != "" {
		f.Folder = s.Store.ResolveFolderAlias(f.LibraryID, f.Folder)
	}
	if v := q.Get("personId"); v != "" {
		f.PersonTMDB, _ = strconv.ParseInt(v, 10, 64)
	}
	if v := q.Get("minHeight"); v != "" {
		n, _ := strconv.Atoi(v)
		f.MinHeight = n
	}
	if v := q.Get("maxHeight"); v != "" {
		n, _ := strconv.Atoi(v)
		f.MaxHeight = n
	}
	if buckets, ok := q["bucket"]; ok {
		f.ResBuckets = buckets
	}
	if genres, ok := q["genre"]; ok {
		f.Genres = genres
	}
	items, err := s.Store.ListItems(f)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	// Exakte Suche ohne einen einzigen Treffer: gleich die Wortanfang-Treffer
	// liefern (User-Wunsch 2026-10-15: „Farrah" findet sonst „FarrahAbraham"
	// nicht, weil der Index nur an _ und - trennt). Gilt für alle Clients,
	// auch ohne den „weitere Treffer"-Knopf. Nicht bei Zufall (LIMIT 20).
	if len(items) == 0 && f.Search != "" && !f.SearchFuzzy && f.Sort != "random" {
		fuzzy := f
		fuzzy.SearchFuzzy = true
		if fi, ferr := s.Store.ListItems(fuzzy); ferr == nil && len(fi) > 0 {
			items = fi
			w.Header().Set("X-Fuzzy-Auto", "1")
		}
	}
	if items == nil {
		items = []model.Item{}
	}
	// "N weitere Treffer"-Button im Frontend (Fuzzy-Präfix-Suche): nur
	// relevant direkt nach einer exakten Suche — im Fuzzy-Modus selbst ist
	// das Feld nutzlos (der User hat die Erweiterung bereits angefordert).
	// Schlanke COUNT-Query (Store.CountItemsFiltered) statt eines zweiten
	// vollen ListItems-Aufrufs: beide nutzen dieselbe WHERE-Logik-Hilfsfunktion
	// (itemsFromWhere in internal/store/items.go), garantieren also weiterhin
	// exakt dieselbe ACL/FSK/Folder/Filter/Cast-Suche wie der Haupt-Query —
	// nur ohne die Item-Zeilen selbst zu laden und ohne attachMetadata/
	// attachVariantCounts (das kostete vorher unnötig Metadata-/Cast-Joins
	// nur für eine reine Zahl). Die Fuzzy-Ergebnismenge ist immer eine
	// Obermenge der exakten (ein Präfix-Match auf "star" trifft auch "star"
	// selbst), daher liefert die Differenz der beiden COUNT-Werte zuverlässig
	// die "weiteren" Treffer — dieselbe Garantie wie vorher bei der
	// ID-Differenz. Response bleibt ein reines JSON-Array (Header statt
	// Body-Umbau) — jeder API-Client (Android/Apple/Linux/FireTV) erwartet
	// hier ein Array und würde an einem gewrappten Objekt brechen.
	// Bei sort=random haengt ListItems ein LIMIT 20 an (siehe Store,
	// "Zufaellige Reihenfolge"-Kommentar), CountItemsFiltered zaehlt aber
	// ALLE Treffer ohne Limit — die Differenz waere in dieser Kombination
	// systematisch ueberhoeht (QM-Review FTS5-Fuzzy-Suche, 2026-09-19).
	// Kein Web-/App-Client kombiniert aktuell Suche+Random, aber der
	// Query-Parameter erlaubt es — Header deshalb fuer diesen Fall nicht
	// setzen, statt eine irrefuehrende Zahl zu liefern.
	if f.Search != "" && !f.SearchFuzzy && f.Sort != "random" {
		// exactCount = len(items): der Haupt-Query oben (ListItems(f)) liefert
		// bereits ALLE exakten Treffer (kein LIMIT, siehe Kommentar unten bei
		// "Frueher: ... LIMIT 300 ... entfernt") — ein zweiter Zähl-Query für
		// den exakten Modus wäre redundant.
		fuzzy := f
		fuzzy.SearchFuzzy = true
		if fuzzyCount, err := s.Store.CountItemsFiltered(fuzzy); err == nil {
			if extra := fuzzyCount - len(items); extra > 0 {
				w.Header().Set("X-Fuzzy-Extra-Count", strconv.Itoa(extra))
			}
		}
		// Fehler beim Fuzzy-Zähl-Query werden bewusst geschluckt — der
		// "weitere Treffer"-Button ist ein Komfort-Feature, kein Grund, die
		// eigentliche (bereits erfolgreiche) Suchantwort scheitern zu lassen.
	}
	writeJSON(w, 200, items)
}

// searchPeople: eigene Schauspieler-Trefferliste für die aufgegliederte
// Suchanzeige (User-Wunsch 2026-09-20). Nimmt dieselben Scope-Parameter wie
// GET /api/items (libraryId/folder/match — kein "search"-Param-Konflikt: der
// Suchbegriff selbst kommt über ?q=), damit ein Client, der z. B. in einer
// TV-Bibliothek sucht, hier nur Personen bekommt, die auch tatsächlich in
// DIESER Bibliothek vorkommen — exakt wie bei der Item-Suche selbst.
func (s *Server) searchPeople(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeError(w, 401, "nicht angemeldet")
		return
	}
	q := r.URL.Query()
	term := q.Get("q")
	f := store.ItemFilter{
		Folder:  q.Get("folder"),
		UserID:  me.ID,
		IsAdmin: me.IsAdmin,
	}
	if !me.IsAdmin && me.MaxAgeRating != nil {
		f.MaxAgeRating = *me.MaxAgeRating
	}
	if ids := q["libraryId"]; len(ids) > 0 {
		for _, v := range ids {
			id, _ := strconv.ParseInt(v, 10, 64)
			if id <= 0 {
				continue
			}
			if !s.requireLibAccess(w, r, id) {
				return
			}
			f.LibraryIDs = append(f.LibraryIDs, id)
		}
		if len(f.LibraryIDs) == 1 {
			f.LibraryID = f.LibraryIDs[0]
			f.LibraryIDs = nil
		}
	}
	people, err := s.Store.SearchPeoplePrefix(term, f)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if people == nil {
		people = []model.Person{}
	}
	writeJSON(w, 200, people)
}

// randomItem liefert ein einzelnes zufälliges Item, auf dem die üblichen Filter greifen.
func (s *Server) randomItem(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	q := r.URL.Query()
	f := store.ItemFilter{
		Search:       q.Get("search"),
		Sort:         "random",
		Folder:       q.Get("folder"),
		Watched:      q.Get("watched"),
		Favorite:     q.Get("favorite"),
		RatingFilter: q.Get("rating"),
		InPlaylist:   q.Get("inPlaylist"),
		MatchState:   q.Get("match"),
		// searchMode=fuzzy: siehe listItems oben — beide Handler müssen
		// dieselben Filter-Parameter auswerten (CLAUDE.md-Regel nach dem
		// playlistId-Vorfall v1.4.6/v1.4.7).
		SearchFuzzy: q.Get("searchMode") == "fuzzy",
		// Zufallswiedergabe soll Hörbücher nie ziehen (User-Wunsch 2026-09-04) —
		// unconditional, nicht an einen Query-Param gebunden.
		ExcludeAudiobooks: true,
	}
	if me != nil {
		f.UserID = me.ID
		f.IsAdmin = me.IsAdmin
		// FSK-Beschränkung nur für Non-Admins: Admins sehen alles.
		if !me.IsAdmin && me.MaxAgeRating != nil {
			f.MaxAgeRating = *me.MaxAgeRating
		}
	}
	if ids := q["libraryId"]; len(ids) > 0 {
		for _, v := range ids {
			id, _ := strconv.ParseInt(v, 10, 64)
			if id > 0 {
				f.LibraryIDs = append(f.LibraryIDs, id)
			}
		}
		if len(f.LibraryIDs) == 1 {
			f.LibraryID = f.LibraryIDs[0]
			f.LibraryIDs = nil
		}
	}
	// Multi-Ordner-Auswahl fürs Zufallswiedergabe-Scoping: "folderSel" repeated,
	// Format "<libId>:<relPath>" (relPath leer = ganze Library). Ersetzt
	// libraryId/folder oben (siehe ItemFilter.Folders in sqlite.go).
	if sels := q["folderSel"]; len(sels) > 0 {
		checked := map[int64]bool{}
		for _, raw := range sels {
			parts := strings.SplitN(raw, ":", 2)
			if len(parts) != 2 {
				continue
			}
			libID, err := strconv.ParseInt(parts[0], 10, 64)
			if err != nil || libID <= 0 {
				continue
			}
			if !checked[libID] {
				if !s.requireLibAccess(w, r, libID) {
					return
				}
				checked[libID] = true
			}
			f.Folders = append(f.Folders, store.FolderSelector{LibraryID: libID, Folder: parts[1]})
		}
	}
	if v := q.Get("personId"); v != "" {
		f.PersonTMDB, _ = strconv.ParseInt(v, 10, 64)
	}
	if v := q.Get("playlistId"); v != "" {
		// "any" = alle sichtbaren Playlists zusammen (Playlist-Uebersicht),
		// sonst eine konkrete ID.
		if v == "any" {
			f.AnyPlaylist = true
		} else {
			f.PlaylistID, _ = strconv.ParseInt(v, 10, 64)
		}
	}
	if v := q.Get("albumId"); v != "" {
		f.MusicAlbumID, _ = strconv.ParseInt(v, 10, 64)
	}
	if v := q.Get("minHeight"); v != "" {
		n, _ := strconv.Atoi(v)
		f.MinHeight = n
	}
	if v := q.Get("maxHeight"); v != "" {
		n, _ := strconv.Atoi(v)
		f.MaxHeight = n
	}
	if buckets, ok := q["bucket"]; ok {
		f.ResBuckets = buckets
	}
	if genres, ok := q["genre"]; ok {
		f.Genres = genres
	}
	tm := newPhaseTimer()
	items, err := s.Store.ListItems(f)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if len(items) == 0 {
		writeError(w, 404, "keine Items in diesem Kontext")
		return
	}
	tm.Mark("datenbank")
	tm.Log("zufall", items[0].ID)
	writeJSON(w, 200, items[0])
}

func (s *Server) listYears(w http.ResponseWriter, r *http.Request) {
	var libID int64
	if v := r.URL.Query().Get("libraryId"); v != "" {
		libID, _ = strconv.ParseInt(v, 10, 64)
	}
	years, err := s.Store.DistinctYears(libID)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if years == nil {
		years = []int{}
	}
	writeJSON(w, 200, years)
}

func (s *Server) getItem(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeError(w, 401, "nicht angemeldet")
		return
	}
	id, err := pathInt(r, "id")
	if err != nil {
		writeError(w, 400, "ungültige id")
		return
	}
	it, err := s.Store.GetItemFor(me.ID, id)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if it == nil {
		writeError(w, 404, "nicht gefunden")
		return
	}
	if !s.requireLibAccess(w, r, it.LibraryID) {
		return
	}
	if !s.requireAgeAllowed(w, r, it.MetadataID) {
		return
	}
	writeJSON(w, 200, it)
}

// getItemVariants liefert alle Items mit derselben metadata_id wie das übergebene
// Item — inklusive des Items selbst. Wird vom Frontend aufgerufen, wenn der
// Detail-Dialog aus einem Kontext geöffnet wird, in dem das Frontend-Klebefeld
// `_variants` nicht gesetzt war (z. B. Path-Search-Dialog, Person-Filter,
// Direktlink). Geschwister in Libraries ohne ACL-Zugriff werden ausgefiltert,
// damit der Endpoint die Existenz fremder Files nicht verrät.
func (s *Server) getItemVariants(w http.ResponseWriter, r *http.Request) {
	me := currentUser(r)
	if me == nil {
		writeError(w, 401, "nicht angemeldet")
		return
	}
	id, err := pathInt(r, "id")
	if err != nil {
		writeError(w, 400, "ungültige id")
		return
	}
	src, err := s.Store.GetItemFor(me.ID, id)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if src == nil {
		writeError(w, 404, "nicht gefunden")
		return
	}
	if !s.requireLibAccess(w, r, src.LibraryID) {
		return
	}
	if src.MetadataID == 0 {
		writeJSON(w, 200, []model.Item{*src})
		return
	}
	all, err := s.Store.ListItems(store.ItemFilter{
		MetadataID: src.MetadataID,
		UserID:     me.ID,
		// IsAdmin: ohne das würde die neue store-seitige ACL-Sperre (siehe
		// ListItems-Kommentar) einen Admin fälschlich auf seine (meist gar nicht
		// vorhandenen) user_library_access-Zeilen einschränken — Admins brauchen dort
		// keine expliziten ACL-Einträge, sie sehen ohnehin alles. Die eigentliche
		// Non-Admin-Filterung passiert hier zusätzlich manuell unten (UserHasLibraryAccess).
		IsAdmin: me.IsAdmin,
	})
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	out := make([]model.Item, 0, len(all))
	for _, v := range all {
		ok, _ := s.Store.UserHasLibraryAccess(me.ID, v.LibraryID, me.IsAdmin)
		if !ok {
			continue
		}
		out = append(out, v)
	}
	writeJSON(w, 200, out)
}
