// grid.js — loadItems + loadItemsBody: das Items-Grid-Loading.
//
// Reihenfolge in index.html:
//   helpers → dialogs → api → cast → player-components → cards → grid → app
//
// Public Functions:
//   loadItems()           — Einstiegspunkt: liest aktuellen UI-State aus,
//                           dispatcht an die richtige Branch (Library /
//                           Playlist / Home / Sammlungen / Person-Filter /
//                           Staffel-Ansicht / Suspicious / Duplicates / …).
//   loadItemsBody()       — die eigentliche grosse Switch-Logik mit
//                           Branches je Anzeige-Modus.
//
// Referenziert state und globale Funktionen aus app.js (renderCard,
// renderFolderCard, renderHomeView, applyNaturalTitleSort, attachVariantCounts,
// groupVariants, restoreSortForContext, currentSortMode, currentMatchMode, …)
// — Aufrufe finden zur Laufzeit nach Boot statt, also OK.

async function loadItems() {
  // Save: vor jedem Re-Render aktuellen ScrollY für den vorigen NavKey ablegen.
  // Restore: nach Render erfolgt im finally-Block — funktioniert auch bei den
  // vielen frühen returns weiter unten (return innerhalb try → finally läuft).
  if (state.lastNavKey) {
    state.scrollPositions.set(state.lastNavKey, window.scrollY);
  }
  const targetKey = navKey();
  // Bibliotheks-Wechsel (auch zu Home/Sammlungen/Playlists/Person-Filter)
  // löscht den Anfangsbuchstaben-Filter komplett — er ist kontextspezifisch
  // (z. B. „M in Filme") und macht in einer anderen Library keinen Sinn mehr.
  // `navLibraryKey()` liefert dafür nur den Bibliotheks-/Kontext-Teil (z. B.
  // "lib:7" statt "lib:7:Billions:s1").
  // 🔴 User-Report 2026-09-06, ZWEI Runden: (1) "wenn ich bei Serien nach
  // Buchstabe filtere, in eine Serie rein gehe und wieder raus, ist der
  // Filter weg" — der Reset feuerte bisher bei JEDER navKey-Änderung, auch
  // bei reinem Rein-und-Raus INNERHALB derselben Bibliothek. (2) Die erste
  // Fix-Version behielt den Filter zwar bibliotheksweit, wendete ihn dabei
  // aber synchron auch INNERHALB der Serie an (Episodentitel matchen selten
  // denselben Buchstaben wie die Show → praktisch alle Folgen ausgeblendet).
  // Endgültige Lösung: der WERT bleibt bibliotheksweit erhalten (dieser
  // Block hier räumt ihn nur beim ECHTEN Bibliothekswechsel weg), ob er
  // sich aber sichtbar AUSWIRKT, entscheidet `applyAlphaFilter()` (app.js)
  // anhand von `state.alphaFilterScopeKey` — nur exakt an dem navKey aktiv,
  // an dem er gesetzt wurde (z. B. die Serien-Übersicht), nicht in jedem
  // navKey darunter/danach.
  // NUR State + Banner zurücksetzen, NICHT setAlphaFilter() rufen: das würde
  // synchron applyAlphaFilter() auf das noch alte, gerade verlassene Grid
  // anwenden und kurz alle vorher ausgeblendeten Kacheln wieder einblenden
  // (sichtbares Aufflackern der vollen Übersicht), bevor der asynchrone
  // Sprung ins Ziel überhaupt fertig geladen ist. Die neuen Kacheln bekommen
  // ihren Filter-Zustand ohnehin frisch über den applyAlphaFilter()-Aufruf
  // im finally-Block.
  if (state.lastNavKey && navLibraryKey(state.lastNavKey) !== navLibraryKey(targetKey) && state.alphaFilter) {
    state.alphaFilter = null;
    state.alphaFilterScopeKey = null;
    const banner = $("#alphaFilterBanner");
    if (banner) banner.classList.add("hidden");
  }
  state.lastNavKey = targetKey;
  NavHistory.record();
  try {
    return await loadItemsBody();
  } finally {
    // Nach jedem Render den Alpha-Filter erneut anwenden (DOM-Cards sind
    // frisch und haben die .alpha-hidden-Klasse noch nicht).
    if (state.lastNavKey === targetKey) NavHistory.settle();
    applyAlphaFilter();
    {
      const l = state.libraries.find(x => x.id == state.currentLibrary);
      applyTileSize(l ? l.kind : null, true);
    }
    // requestAnimationFrame: Browser hatte einen Frame Zeit, das Grid zu
    // layouten — sonst landen wir auf scrollY=0 weil der Inhalt noch nicht
    // hoch genug ist. Doppelt rAF, weil rendering manchmal zwei Frames
    // braucht (gerade bei content-visibility:auto auf Cards).
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const saved = state.scrollPositions.get(targetKey);
      window.scrollTo(0, saved != null ? saved : 0);
      // 🔴 User-Report 2026-09-06 ("ich bin immer ganz oben, das hatten wir
      // schon einmal besser"): bei sehr vielen Kacheln (z.B. 219 Serien)
      // reicht der doppelte rAF nicht immer — `content-visibility:auto` +
      // `contain-intrinsic-size` liefert beim allerersten Layout-Pass nur
      // eine GESCHÄTZTE Höhe für off-screen-Kacheln, die sich erst korrigiert,
      // sobald der Browser sie tatsächlich vermisst/rendert. Der Browser
      // clampt `scrollTo` auf die zu diesem frühen Zeitpunkt noch zu kleine
      // maximale Scroll-Höhe — ohne einen zweiten, späteren Versuch bleibt
      // die Seite dauerhaft bei dieser zu niedrigen Position hängen, auch
      // nachdem der Inhalt final seine echte Höhe erreicht hat. Ein
      // Korrektur-Versuch nach 200ms reicht in der Praxis, ohne spürbares
      // Ruckeln zu verursachen (nur EIN zusätzlicher scrollTo-Call, kein
      // Loop) — nur wenn `saved` tatsächlich noch nicht erreicht ist.
      if (saved != null && saved > 0) {
        setTimeout(() => {
          if (state.lastNavKey === targetKey && window.scrollY < saved) {
            window.scrollTo(0, saved);
          }
        }, 200);
      }
    }));
  }
}

async function loadItemsBody() {
  const grid = $("#grid");
  // Reset für den Season-Fallback-Info-Header (s. u.) — nur der TV-Season-
  // Fallback-Zweig setzt das, jeder andere Anzeige-Modus (Playlist/Home/
  // Sammlungen/Person-Filter/…) soll ihn nie sehen.
  state.pendingShowInfoHeader = null;
  // Reset hier zentral statt in jeder einzelnen render*-Funktion: "Alle
  // Titel" (renderAllTracksList) setzte die Klasse, entfernte sie aber
  // nirgends beim Verlassen der Musik-Bibliothek — #grid blieb dadurch in
  // Filme/Serien/Privat-Libraries auf display:block hängen, eine einzelne
  // Kachel füllte die komplette Breite (User-Bericht 2026-09-04,
  // Screenshot: riesiges Einzel-Poster statt Kachel-Grid). Die
  // Musik-Listen-Renderer setzen sie bei Bedarf selbst wieder.
  grid.classList.remove("track-list-grid");
  // Bibliotheken mit „🖼 Bilder": ALLE Kacheln (Ordner, Videos, Bilder) einheitlich
  // im Hochformat, damit gemischte Ebenen ein ruhiges Raster ergeben (seit 1.6.32).
  {
    const libP = state.libraries && state.libraries.find(l => l.id == state.currentLibrary);
    grid.classList.toggle("grid--portrait", !!(libP && libP.imagesEnabled && libP.kind !== "music"
      && !state.currentPlaylist && !state.playlistsView));
  }
  // "☰ Spalten"-Button (User-Wunsch 2026-09-14): zentral verstecken, genau wie
  // oben bei "track-list-grid" — nur `renderMusicColumnHeader` (music.js)
  // zeigt ihn wieder, und zwar nur dann, wenn es diesen Durchlauf tatsächlich
  // eine Spalten-Kopfzeile gerendert hat (Album-/Titel-Listenansicht). So
  // bleibt die Sichtbarkeit exakt an das reale Vorhandensein einer
  // Spalten-Ansicht gekoppelt, unabhängig davon, über welchen der drei Wege
  // (Album-Übersicht als Liste, "Alle Titel", Album-Detail-Trackliste) man
  // dorthin kam.
  $("#musicColumnsBtn").classList.add("hidden");
  // Default: keine Folder im Render-Snapshot. Der Standard-Library-Pfad
  // setzt das später auf die echte Folder-Liste; alle anderen Pfade
  // (Favoriten/Duplikate/Suspicious/Interlaced/Person/Collections/Playlists)
  // rendern keine Folders, also Reset hier sauber halten — sonst würden
  // Alphabet-Sidebar-Buchstaben aus einer vorherigen Library-Root weiterleben.
  state.lastRenderedFolders = [];
  // Sortierung wiederherstellen, wenn der Kontext (Library/Folder/…) gewechselt
  // hat — so merkt sich jeder Ordner seine zuletzt gewählte Sortierung.
  const ctxKey = sortStorageKey();
  if (ctxKey !== state.lastSortContextKey) {
    state.lastSortContextKey = ctxKey;
    restoreSortForContext();
  }
  // Sequenz-Token: wenn in der Zwischenzeit ein neuer loadItems-Aufruf startet
  // (z. B. durch schnelles Tippen ins Suchfeld), sollen unsere stale-Responses
  // das Grid nicht mehr überschreiben.
  const mySeq = ++state.loadSeq;
  const stale = () => mySeq !== state.loadSeq;
  renderBreadcrumb({});

  // Staffel-Toggle-Button: sichtbar in TV-Libraries (Root + Show-Folder).
  // Effective-State wird aus library-weitem Default + optional pro-Serie-Override gebildet.
  {
    const lib0 = state.libraries.find(l => l.id == state.currentLibrary);
    // Ordner-Sammlung (1.4.57): innerhalb des über „Sammlungen" geöffneten
    // Ordners nie die Staffel-Ansicht. Wer den Ordner verlässt (Bibliotheks-
    // Wurzel, andere Serie, Startseite …), verliert die Sperre wieder.
    const fv = state.forcedFolderView;
    const forced = !!(fv && fv.libraryId == state.currentLibrary && state.currentFolder &&
      (state.currentFolder === fv.folder || state.currentFolder.startsWith(fv.folder + "/")));
    if (fv && !forced) state.forcedFolderView = null;
    const eligible = lib0 && lib0.kind === "tv" && !forced;
    $("#seasonViewBtn").classList.toggle("hidden", !eligible);
    if (!eligible) { state.seasonView = false; state.currentSeason = null; }
    else {
      state.seasonView = seasonViewEffective();
      $("#seasonViewBtn").classList.toggle("active", !!state.seasonView);
      // Kein Show-Folder offen oder Toggle deaktiviert → Season zurücksetzen
      if (!state.currentFolder || !state.seasonView) state.currentSeason = null;
    }
  }

  // Musik-Toggle-Buttons: nur im Library-Root sichtbar (Listenansicht +
  // "Alle Titel" beziehen sich beide auf die Album-Übersicht bzw. die ganze
  // Bibliothek, nicht auf einen einzelnen Unterordner der normalen
  // Ordner-Navigation).
  {
    const lib0 = state.libraries.find(l => l.id == state.currentLibrary);
    // Playlist-/Start-/Sammlungs-Ansichten behalten state.currentLibrary teils bei
    // (z. B. Playlist aus einer Musik-Bibliothek geöffnet) — dort gilt NICHT die
    // Album-Übersicht, sonst verschwand „☑ Auswählen" in Playlisten.
    const otherView = state.currentPlaylist || state.playlistsView || state.homeView || state.collectionsView;
    // !! ist Pflicht: ohne Bibliothek (Playlist-Ansicht) wäre lib0 undefined, und
    // classList.toggle("hidden", undefined) SCHALTET dann nur um statt zu setzen —
    // der Button flackerte so je Ladevorgang zwischen sichtbar und versteckt.
    const musicEligible = !!(lib0 && lib0.kind === "music" && state.currentFolder === null && !otherView);
    $("#musicListViewBtn").classList.toggle("hidden", !musicEligible);
    $("#musicAllTracksBtn").classList.toggle("hidden", !musicEligible);
    $("#musicAllTracksBtn").classList.toggle("active", musicEligible && !!state.musicAllTracks);
    if (!musicEligible) state.musicAllTracks = false;
    // "☑ Auswählen" in der Album-ÜBERSICHT ausblenden: dort sind es Alben,
    // keine einzelnen Songs — Bulk-Auswahl/Playlist-Hinzufügen ergibt dort
    // keinen Sinn (playlist_items sind pro Track). Bleibt sichtbar in "Alle
    // Titel" (state.musicAllTracks) und innerhalb eines geöffneten Albums
    // (state.currentAlbum), wo renderMusicTrackRow echte Tracks rendert
    // (User-Bericht 2026-09-04: "Playlist fehlt immer noch" — er stand in
    // der Album-Übersicht, wo es das absichtlich nicht gibt).
    const albumRootOnly = musicEligible && !state.musicAllTracks && state.currentAlbum == null;
    $("#selectModeBtn").classList.toggle("hidden", albumRootOnly);
    if (albumRootOnly && state.selectionMode) setSelectionMode(false);
  }

  // Sort-/Filter-Felder auf die Bibliothek zuschneiden: Musik-Bibliotheken
  // brauchen weder Auflösungs- noch Gesehen-/Bewertungs-Filter (Video-
  // spezifisch, "Gesehen" wird für Musik bewusst nicht geführt, siehe
  // Musik-Feature-Doku "Watched wird für Musik in v1 bewusst NICHT belegt"),
  // dafür Künstler/Album als zusätzliche Sortier-Optionen. Jede <option>
  // trägt data-kinds="movies,tv,private,music" — ohne aktive Library
  // (Home/Sammlungen/Playlists) bleibt alles sichtbar (User-Bericht
  // 2026-09-04: "Suche nach Künstler klappt gar nicht" + "Felder sollen nur
  // die für Musik relevanten zeigen").
  {
    const lib0 = state.libraries.find(l => l.id == state.currentLibrary);
    const kind = lib0 ? lib0.kind : null;
    const sortSelect = $("#sortSelect");
    let selectedStillVisible = false;
    // Wartungs-/Zuordnungs-Filter (Duplikate, Mehrere Versionen, Ähnliche
    // Dateinamen, Ohne TMDB-Zuordnung, Alle Unbestätigten, Verdächtige
    // Zuordnungen, Nur Interlaced — data-admin-only in index.html) sind
    // Admin-Werkzeuge zum Aufräumen der Bibliothek, kein normales Browsing-
    // Feature — für Non-Admins ausgeblendet (User-Vorgabe 2026-09-07,
    // zusammen mit dem Trickplay-Status-ACL-Fix). "♡ Nur Favoriten" bleibt
    // bewusst NICHT admin-only, das ist ein normales Nutzer-Feature.
    const isAdmin = !!(state.me && state.me.isAdmin);
    for (const opt of sortSelect.options) {
      const kindsAttr = opt.dataset.kinds;
      const kindAllowed = !kindsAttr || !kind || kindsAttr.split(",").includes(kind);
      const adminAllowed = !opt.dataset.adminOnly || isAdmin;
      const imagesAllowed = !opt.dataset.imagesOnly || !!(lib0 && lib0.imagesEnabled);
      const allowed = kindAllowed && adminAllowed && imagesAllowed;
      opt.hidden = !allowed;
      if (allowed && opt.value === sortSelect.value) selectedStillVisible = true;
    }
    if (!selectedStillVisible) sortSelect.value = "title";
    const isMusicKind = kind === "music";
    $("#resolutionFilterLabel").classList.toggle("hidden", isMusicKind);
    $("#watchedFilterLabel").classList.toggle("hidden", isMusicKind);
    $("#ratingFilterLabel").classList.toggle("hidden", isMusicKind);
    $("#playlistFilterLabel").classList.toggle("hidden", isMusicKind || !state.currentLibrary
      || !!(state.currentPlaylist || state.playlistsView || state.homeView || state.collectionsView));
    // Genre-Filter ist bewusst NICHT bei Musik ausgeblendet (anders als
    // Auflösung/Gesehen/Bewertung oben) — der Filter gilt global für
    // Filme/Serien UND Musik (User-Wunsch 2026-09-06). Nur bei Privat-Libs
    // (kein Genre-Konzept) und ohne aktive Library (Home/Sammlungen/
    // Playlists) ausgeblendet.
    $("#genreFilterLabel").classList.toggle("hidden", !kind || kind === "private");
    // Typ-Filter (Alles/Nur Bilder/Nur Videos) nur in Bibliotheken mit „🖼 Bilder".
    const showTypeFilter = !!(lib0 && lib0.imagesEnabled && !isMusicKind);
    $("#typeFilterLabel").classList.toggle("hidden", !showTypeFilter);
    if (!showTypeFilter) $("#typeFilter").value = "";
    applyTileSize(kind, false);
    // Suchfeld-Beschriftung an die Bibliothek anpassen (User-Wunsch
    // 2026-09-04): "Titel oder Schauspieler" passt für Musik nicht (kein
    // Cast), dort sucht man nach Künstler/Album.
    $("#searchInput").placeholder = isMusicKind ? "Titel, Künstler oder Album…" : "Titel, Schauspieler oder Genre…";
  }

  // Trickplay-Fehler-View (aus dem Trickplay-Manager-Dialog ausgelöst):
  // flache Library-übergreifende Liste aller Items mit trickplay_status=failed.
  // ✕ im Breadcrumb öffnet den Trickplay-Manager-Dialog wieder.
  if (state.tpFailedView) return await renderTpFailedView();

  // Startseite: bei aktiver Suche wird sie zu einer globalen Suche quer
  // über alle Libraries; sonst die drei klassischen Sektionen aus /api/home.
  if (state.homeView) return await renderHomeBranch();

  // Playlist-Ansicht
  if (state.currentPlaylist) return await renderPlaylistBranch();

  // Playlists-Ansicht (Root): zeigt alle Playlists als Kacheln + eigene Toolbar.
  //
  // ⚠ Sobald ein Video-Filter aktiv ist (Suche, Sortierung, Gesehen,
  // Favoriten, Auflösung), zeigt die Übersicht stattdessen die TITEL aus
  // allen sichtbaren Playlists — Playlist-Kacheln kennen weder „zuletzt
  // gespielt" noch „gesehen", die Filterleiste lief dort also ins Leere
  // (User-Frage 2026-09-17: „ob die Filter wie zum Beispiel zuletzt gespielt
  // hier auch über alle Playlist greifen"). Ohne aktiven Filter bleibt es
  // bei den Kacheln — das ist der normale Einstieg.
  if (state.playlistsView && !state.currentPlaylist) {
    if (playlistsRootHasActiveFilter()) return await renderAllPlaylistItemsBranch();
    return await renderPlaylistsRootBranch();
  }

  // Collections-Ansicht: zeigt alle TMDB-Sammlungen, in die mindestens ein Film fällt.
  if (state.collectionsView) return await renderCollectionsBranch();

  // Ermittler-Katalog: Team ohne eigenen Ordner (views.js, seit 1.4.65). Gilt
  // nur, solange man im Serien-Ordner steht, aus dem das Team geöffnet wurde.
  if (state.catalogTeam) {
    const ct = state.catalogTeam;
    if (ct.libraryId == state.currentLibrary && ct.folder === state.currentFolder &&
        !state.homeView && !state.playlistsView && !state.personFilter) {
      renderBreadcrumb({});
      return await renderCatalogTeamView(grid, stale);
    }
    state.catalogTeam = null;
  }

  // Person-Filter-Ansicht: zeigt quer über alle Libraries alle Items, bei denen
  // die gewählte Person im Cast ist. Filme und Serien werden getrennt gerendert:
  //   - Filme: Standard-Kacheln, chronologisch sortiert (neueste zuerst)
  //   - Serien: pro Show genau EINE Kachel mit Show-Poster. Klick navigiert zur
  //     Serie wie aus dem Episoden-Titel heraus.
  if (state.personFilter) return await renderPersonFilterBranch();

  // "🔀 Mehrere Versionen" (Dropdown-Option, seit 2026-09-02): zeigt genau die
  // Kacheln, die im normalen Grid einen ×N-Varianten-Badge tragen würden —
  // im Unterschied zu "Duplikate" (flach, jede Datei einzeln, library-
  // übergreifend über alle Libs gleichen Kinds) bleibt diese Ansicht auf die
  // GERADE BETRACHTETE Bibliothek beschränkt (User-Wunsch: "jeweils auf
  // Bibliotheken bezogen, in Serien nur von Serien") und mergt wie gewohnt
  // zu einer Kachel pro Titel/Episode. Nutzt items[].variantCount, das
  // ListItems ohnehin für JEDES Item mitliefert (global gezählt, s.
  // attachVariantCounts) — kein neuer Server-Endpoint nötig. Scope wie die
  // anderen Flat-Sorts: aktueller Ordner rekursiv falls gesetzt, sonst ganze
  // Library.
  if ($("#sortSelect").value === "multiversion" && state.currentLibrary) return await renderMultiversionBranch();

  // "≈ Ähnliche Dateinamen" (Dropdown-Option): Fast-Duplikate — Dateiname zu
  // ≥ 90 % identisch (nach Normalisierung: klein, ohne Endung, ohne " (N)"),
  // exakt gleiche Auflösung, Laufzeit ±1 s. Fängt "film.mp4" ↔ "film (2).mp4"
  // und "film.wmv" ↔ "film.mp4", die der "Duplikate"-Filter (metadata_id)
  // nicht sieht. Löste 2026-09-02 den strengeren "⧉ Datei in anderem Ordner"-
  // Filter (exakter Name + Größe) komplett ab, der eine echte Teilmenge davon
  // war (jedes Größen-Duplikat hat zwangsläufig auch gleiche Auflösung+Länge)
  // und zuletzt immer 0 Treffer brachte. Scoped auf den aktuellen Ordner
  // (falls in einem, rekursiv), sonst ganze Library.
  if ($("#sortSelect").value === "simnames" && state.currentLibrary) return await renderSimNamesBranch();

  // Verdächtige TMDB-Zuordnungen (Dropdown-Option). Server-seitig heuristisch
  // bestimmt: kein Token-Overlap zwischen Top-Folder und Metadata-Titel, kein
  // Jahres-Match → wahrscheinlich falsch gematcht.
  if ($("#sortSelect").value === "suspicious" && state.currentLibrary) return await renderSuspiciousBranch();

  // Interlaced-Ansicht (via Sort-Dropdown): flache Liste aller Items mit
  // mindestens einem Video-Stream, dessen field_order Halbbilder hat. Gut
  // für Diagnose und gezielten Force-Re-Encode mit Deinterlace.
  if (currentInterlacedMode() === "yes" && state.currentLibrary) return await renderInterlacedBranch();

  // Duplikate-Ansicht (via Sortierungs-Dropdown-Option): alle Items mit mehrfach
  // vergebener metadata_id, flach innerhalb der aktuellen Library, und OHNE
  // Merge — der User will ja gerade jede Einzeldatei sehen, um Kopien vergleichen
  // und ggf. löschen zu können.
  if ($("#sortSelect").value === "duplicates" && state.currentLibrary) return await renderDuplicatesBranch();

  // Musik-Bibliotheken haben ihren EIGENEN Flat-Pfad weiter unten (Album-
  // Übersicht/"Alle Titel"), der die Listenansicht respektiert — einmal
  // zentral nachschlagen, von den Favoriten- UND FLAT_SORTS-Weichen unten
  // genutzt (gleicher Bug wie bei "Zuletzt abgespielt": User-Bericht
  // 2026-09-04 "diese dürfen natürlich nicht in der Filmfavoriten-Liste mit
  // erscheinen" — Scope ist zwar bereits korrekt auf state.currentLibrary
  // begrenzt, aber ohne diese Weiche ignorierte die Ansicht den
  // Listen-Toggle genau wie beim Sortier-Bug).
  const musicFlatLib = state.libraries.find(l => l.id == state.currentLibrary);
  const isMusicFlatLib = musicFlatLib?.kind === "music";

  // Favoriten-Modus (via Sort-Dropdown): flache Ansicht ohne Ordner-Struktur.
  // SCOPE: nur nach unten flach — im Library-Root die ganze Library, in einem
  // Unterordner NUR dessen Favoriten (rekursiv inkl. Unterordner), nicht
  // library-weit (gleiche Konvention wie die Flat-Sorts / der folder-gescopte
  // Scan; User-Wunsch 2026-08-30). Library-Wechsel wirkt weiterhin.
  if (currentFavoriteMode() && state.currentLibrary && !isMusicFlatLib) return await renderFavoritesFlatBranch();

  // Flache Sort-Modi: "Zuletzt abgespielt", "Zuletzt hinzugefügt", "Laufzeit",
  // "Veröffentlicht" und "Dateiname". Alle ignorieren die Ordner-STRUKTUR
  // (keine Folder-Kacheln) und zeigen eine flache Liste. SCOPE: nur nach
  // unten flach — im Library-Root die ganze Library, in einem Unterordner
  // NUR dessen Inhalt (rekursiv), nicht library-weit hochziehen. Server
  // sortiert (bei played zusätzlich Filter auf last_played_at IS NOT NULL)
  // und filtert `folder` rekursiv via LIKE. "released" seit 2026-09-05
  // ergänzt (User-Wunsch: bei Serien ohne TMDB-Staffelstruktur, z.B. Tatort
  // mit Kommissar-Unterordnern statt TMDB-Staffeln, soll "Veröffentlicht"
  // alle Folgen auf der aktuellen Ordnerebene inkl. Unterordnern
  // chronologisch zeigen). "filename" (Dateiname) ebenfalls seit 2026-09-05
  // NEU als eigener Sort-Key ergänzt — BEWUSST NICHT einfach "title" (Name)
  // in dieses Set aufgenommen: "title" ist der App-weite Default-Sort und
  // würde dann JEDE Ordner-Kachel-Ansicht (Library-Root, Drilldown-Ordner)
  // permanent flach schalten. "filename" ist ein eigener, explizit vom User
  // gewählter Sort-Key (Backend sortiert dabei IMMER nach i.title/Dateiname,
  // nie nach einem eventuellen TMDB-Titel), der genau dieses Flatten sicher
  // nur bei aktiver Auswahl auslöst — nützlich für Serien wie Tatort, deren
  // Dateinamen Jahr+Episodennummer tragen, aber nicht durchgängig pro Folge
  // TMDB-gematcht sind.
  const FLAT_SORTS = new Set(["played", "added", "duration", "size", "released", "filename"]);
  const flatSort = $("#sortSelect").value;
  // Musik-Bibliotheken haben ihren EIGENEN Flat-Sort-Pfad weiter unten
  // (Album-Übersicht/"Alle Titel"), der die Listenansicht respektiert —
  // dieser generische Zweig würde "Zuletzt abgespielt" IMMER als Kachel-
  // Grid rendern, unabhängig vom Listen-Toggle (User-Bericht 2026-09-04).
  // Bibliotheken mit "🖼 Bilder": KEIN Flatten — Bilder hängen an der Ordner-
  // Struktur. Die Flat-Sorts sortieren dort stattdessen die sichtbare Ebene
  // (Ordner, Videos, Bilder; renderDefaultLibraryGrid). Vorher zeigte z. B.
  // „Hinzugefügt" nur die Videos rekursiv und versteckte jeden Bild-Ordner,
  // der auch ein Video enthielt — der Sortier-Modus ist pro Browser
  // gespeichert, daher sah dieselbe Bibliothek auf zwei Rechnern verschieden
  // aus (User-Bericht 2026-11-26).
  const imagesFlatLib = !!(musicFlatLib && musicFlatLib.imagesEnabled && !isMusicFlatLib);
  if (FLAT_SORTS.has(flatSort) && state.currentLibrary && !isMusicFlatLib && !imagesFlatLib) return await renderFlatSortLibraryBranch();

  if (!state.currentLibrary) {
    grid.innerHTML = `<div class="empty">Noch keine Bibliothek. Klicke auf 📁, um eine hinzuzufügen.</div>`;
    return;
  }

  // In einem TV-Subfolder automatisch nach Episode sortieren (außer der User hat
  // bewusst eine andere Sortierung gewählt).
  const lib = state.libraries.find(l => l.id == state.currentLibrary);
  let sort = currentSortMode();
  if (lib && lib.kind === "tv" && state.currentFolder !== null && sort === "title") {
    sort = "episode";
  }

  // Staffel-Ansicht: Toggle aktiv + TV-Lib + Show-Ordner. Zwei Modi:
  //  (a) state.currentSeason === null → Staffel-Kacheln (Drilldown-Eintritt)
  //  (b) state.currentSeason === N    → flache Folgen-Liste der Staffel
  // Bei aktivem „Ohne TMDB-Zuordnung"-Filter muss die Staffel-Ansicht jedoch
  // weichen — die Seasons-API kennt nur Items mit erkennbarem SxxExx im Pfad,
  // unmatched Bonus-/Extras-/Behind-the-Scenes-Dateien wären sonst unsichtbar.
  // GLEICHES gilt für einen aktiven Auflösungsfilter (seit 2026-09-02,
  // User-Wunsch): die Seasons-API mergt mehrere Dateien derselben Episode
  // (z. B. 720p + 360p) zu EINEM Owned-Slot mit Varianten-Dropdown — ein
  // Auflösungsfilter hätte dort keinerlei Wirkung ("aktuell passiert gar
  // nichts", User-Report) UND würde die gezielte Auswahl "nur die 360p-Datei
  // dieser Folge, nicht die 720p-Variante" unmöglich machen. Mit aktivem
  // Filter fällt die Ansicht auf die normale flache Ordner-Liste zurück
  // (weiterhin auf state.currentFolder = den Show-Ordner gescoped, rekursiv
  // wie jeder andere Ordner) — dort filtert der Server pro Datei, jede
  // Auflösungs-Variante bleibt ein eigenes, einzeln löschbares Item.
  const matchMode = currentMatchMode();
  // Bewusst NICHT mehr an `state.seasonView` gegated (Bug, gefixt 2026-09-06,
  // User-Report "Ich sehe den Poster-Button nicht"): der Fallback-Zweig unten
  // setzt `seasonView:<lib>:<folder>` dauerhaft auf "0", sobald einmal keine
  // Staffel-Struktur erkannt wurde — bei jedem SPÄTEREN Öffnen desselben
  // Ordners war `state.seasonView` dadurch schon "false" und der GESAMTE
  // Block (inkl. Info-Header) wurde komplett übersprungen, nicht nur die
  // Staffel-Kachel-Darstellung. Der Seasons-API-Call läuft jetzt immer für
  // TV-Ordner (auch mit deaktivierter Staffel-Ansicht) — die Entscheidung
  // "Kacheln vs. normale Liste" fällt weiterhin anhand `state.seasonView`,
  // aber NUR das betrifft, nicht mehr den Info-Header.
  if (lib && lib.kind === "tv" && state.currentFolder
      && matchMode !== "unmatched" && matchMode !== "unconfirmed"
      && state.resBuckets.size === 0 && state.genreFilter.size === 0 && !currentPlaylistFilter()) {
    let data;
    try {
      data = await api(`/api/libraries/${state.currentLibrary}/seasons?folder=${encodeURIComponent(state.currentFolder)}`);
    } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    const hasSeasons = !!(data.seasons && data.seasons.length > 0);
    // Selbstheilung eines veralteten "keine Staffeln"-Merkers (Bug, gefixt
    // 2026-09-10, User-Report "Wenn ich eine Serie manuell zuordne, werden
    // die Folgen nicht zu Staffeln gruppiert"): der Sackgassen-Fallback
    // unten schreibt `seasonView:<lib>:<folder>="0"` dauerhaft in
    // localStorage — bis dahin gab es KEINEN automatischen Weg, diesen
    // Merker wieder loszuwerden, wenn der Ordner NACHTRÄGLICH (z.B. durch
    // eine manuelle Zuordnung) doch echte Staffeldaten bekam. matching.js
    // räumt den Key seit diesem Fix zwar bei einer NEUEN Zuordnung auf, aber
    // bereits VOR dem Fix gesetzte Merker (wie bei diesem User) blieben
    // ohne manuellen Browser-Console-Eingriff für immer hängen. Hier statt
    // nur schreibseitig auch LESESEITIG reagieren: liefert die Seasons-API
    // jetzt tatsächlich Staffeln, aber der Pro-Ordner-Merker steht noch auf
    // "0", ist der Merker offensichtlich veraltet (er wird an KEINER
    // anderen Stelle im Code auf "0" gesetzt außer genau hier im
    // Sackgassen-Fallback) — Key entfernen und effektiven Zustand neu
    // berechnen (fällt auf den Library-Default zurück, respektiert also
    // eine bewusst library-weit ausgeschaltete Staffel-Ansicht weiterhin).
    if (state.currentSeason == null && hasSeasons) {
      const staleKey = `seasonView:${state.currentLibrary || 0}:${state.currentFolder}`;
      if (localStorage.getItem(staleKey) === "0") {
        try { localStorage.removeItem(staleKey); } catch {}
        state.seasonView = seasonViewEffective();
      }
    }
    // Sackgassen-Vermeidung (User-Report 2026-09-05, "Tatort" mit Kommissar-
    // Unterordnern statt TMDB-Staffeln): wenn die Seasons-API auf oberster
    // Ebene (kein Staffel-Klick, currentSeason===null) NICHTS liefert — Ordner
    // noch nicht TMDB-zugeordnet, oder die physische Struktur passt schlicht
    // nicht zu TMDB-Staffeln — bringt die "Keine Staffel-Daten"-Meldung den
    // User nicht weiter. Staffel-Ansicht für GENAU diesen Ordner einmalig
    // automatisch abschalten (persistiert wie ein manuelles Toggle) — nur
    // beim ÜBERGANG true→false, sonst würde der Toast bei jedem Öffnen erneut
    // feuern, seit der Fallback-Zweig nicht mehr `state.seasonView`-gegated ist.
    if (state.currentSeason == null && !hasSeasons && state.seasonView) {
      try { localStorage.setItem(`seasonView:${state.currentLibrary || 0}:${state.currentFolder}`, "0"); } catch {}
      state.seasonView = false;
      showToast("Keine Staffel-Struktur erkannt – zeige normale Ordner-Ansicht", { kind: "info" });
    }
    if (state.seasonView && hasSeasons) {
      renderBreadcrumb({});
      if (state.currentSeason == null) {
        renderSeasonFolders(grid, data);
      } else {
        renderSeasonEpisodes(grid, data, state.currentSeason);
      }
      return;
    }
    // Fällt durch in die normale Ordner-/Datei-Ansicht unten (rekursiv wie
    // jeder andere Ordner, Sortierung/Filter funktionieren unverändert).
    // Info-Header davor (User-Wunsch 2026-09-06): `data.show` ist gesetzt,
    // wenn der Ordner TMDB-zugeordnet ist (auch ohne erkennbare Staffel-
    // Struktur, Tatort/Terra-X-Fall) oder ein Custom-Poster gesetzt wurde —
    // sonst der schlanke "unmatched"-Header. Nur auf oberster Ebene
    // (currentSeason===null); innerhalb einer Staffel mit deaktivierter
    // Kachel-Ansicht (Rand-Fall) bleibt es bei der reinen Dateiliste.
    if (state.currentSeason == null) {
      state.pendingShowInfoHeader = data.show || { unmatched: true, folder: state.currentFolder };
    }
  }

  // Musik-Bibliotheken (seit 2026-09-04): Album-Kacheln im Library-Root,
  // Track-Liste beim Öffnen eines Albums (state.currentAlbum). Greift NUR im
  // Root — normale Ordner-Navigation (Unterordner) bleibt für Musik-Libs
  // unverändert nutzbar (Ordnerstruktur bleibt Navigation, kanonische Album-
  // Identität kommt separat aus den Tags).
  if (lib && lib.kind === "music" && state.currentFolder === null) return await renderMusicLibraryBranch();

  return await renderDefaultLibraryGrid();

  // --- Extrahierte Anzeige-Branches (Schritt 2 Modularisierung, siehe CLAUDE.md) ---
  // Jede Funktion ist eine reine Verschiebung des vormaligen if-Branch-Bodys,
  // ohne Logikänderung. Bleiben als verschachtelte Funktionen (statt Top-Level),
  // damit sie grid/stale/mySeq/lib/sort/matchMode/musicFlatLib/... unverändert
  // per Closure sehen — keine Parameter-Umbauten nötig, null Referenz-Risiko.
  async function renderTpFailedView() {
    const params = new URLSearchParams({ trickplay: "failed", sort: "title", dir: "asc" });
    let items = [];
    try { items = await apiGetCached(`/api/items?${params}`); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    renderBreadcrumb({ tpFailedView: true, searchCount: items.length });
    if (!items.length) {
      grid.innerHTML = `<div class="empty">Keine Items mit Trickplay-Fehler.</div>`;
      return;
    }
    const merged = groupVariants(items);
    state.lastRenderedItems = merged;
    grid.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const it of merged) frag.appendChild(renderCard(it));
    grid.appendChild(frag);
    return;
  }

  async function renderHomeBranch() {
    const sq = $("#searchInput").value.trim();
    $("#searchClear").classList.toggle("hidden", sq === "");
    // Mindestlänge 2 — bei 1 Buchstaben matcht die Suche zu viel (LIKE %h%
    // gegen alle Libraries plus Schauspieler-EXISTS-Subquery), das Ergebnis
    // ist nicht hilfreich und der Roundtrip mehrere Sekunden.
    if (sq.length >= 2) {
      let items = [];
      let fuzzyExtraCount = 0;
      try {
        const params = new URLSearchParams({ search: sq, sort: "title", dir: "asc" });
        // Ungecacht, damit X-Fuzzy-Extra-Count ausgewertet werden kann —
        // sonst fehlt auf der Startseite der „N weitere Treffer"-Button
        // („Muti" fand Mutiny nicht, nur „Mutin" per Auto-Fallback).
        const meta = await fetchItemsWithMeta(`/api/items?${params}`);
        items = meta.data;
        fuzzyExtraCount = meta.fuzzyExtraCount;
        state.fuzzySearchParams = new URLSearchParams(params);
        state.lastSearchRawItems = items;
      } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      renderBreadcrumb({ homeRoot: true, searchCount: items.length, fuzzyExtraCount });
      grid.innerHTML = "";
      const frag = document.createDocumentFragment();
      // appendSearchResultCards setzt state.lastRenderedItems selbst (siehe
      // dort — muss exakt die tatsächlich gerenderten Kacheln widerspiegeln,
      // ein separates groupVariants(items) hier konnte bei Treffern über
      // mehrere Bibliotheken hinweg abweichen, siehe Bugfix-Kommentar dort).
      // 🔴 Bug (User-Report 2026-09-20): Suche nach "Kaley" (Schauspielerin
      // Kaley Cuoco, aber kein Filmtitel "Kaley") zeigte 0 Treffer — der
      // frühere Code brach bei items.length === 0 SOFORT mit "Keine Treffer"
      // ab, BEVOR appendSearchResultCards() (und damit die unabhängige
      // Schauspieler-Sektion über GET /api/search/people) überhaupt lief.
      // Seit der Trennung von Item- und Personen-Suche (2026-09-20) ist ein
      // Name-only-Treffer ohne jeden Titel-Treffer der Normalfall, kein
      // Edge-Case mehr — appendSearchResultCards muss deshalb IMMER laufen,
      // auch bei einer leeren items-Liste (sie zeigt selbst "Keine Treffer",
      // wenn wirklich nichts gefunden wurde — inklusive der Personen-Sektion).
      const shown = await appendSearchResultCards(frag, items, { term: sq });
      grid.appendChild(frag);
      renderBreadcrumb({ homeRoot: true, searchCount: shown, fuzzyExtraCount });
      return;
    }
    let data;
    try { data = await api("/api/home"); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    renderBreadcrumb({ homeRoot: true });
    renderHomeView(grid, data);
    return;
  }

  async function renderPlaylistBranch() {
    let items = [];
    try {
      // Sortierung wie in jeder anderen Ansicht ueber #sortSelect steuerbar
      // (Default ohne Auswahl: manuelle playlist_items.position, siehe
      // Store.PlaylistItems). currentSortMode() mappt "shuffle" bereits auf
      // "title" — client-seitig danach gewuerfelt wie ueberall sonst auch.
      const params = new URLSearchParams();
      params.set("sort", currentSortMode());
      const dir = effectiveSortDir();
      if (dir) params.set("dir", dir);
      items = await api(`/api/playlists/${state.currentPlaylist}/items?${params}`);
    } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    // Client-seitige Filter anwenden (Suche/Favorit/Watched/Bewertung)
    const q = $("#searchInput").value.trim().toLowerCase();
    const wat = $("#watchedFilter").value;
    const fav = currentFavoriteMode();
    const rat = currentRatingFilter();
    const resB = Array.from(state.resBuckets || []);
    const RES_RANGES = { "4k": [2000, Infinity], "2k": [1400, 1999], "1080p": [1000, 1399], "720p": [700, 999],
      "576p": [540, 699], "540p": [500, 539], "480p": [440, 499], "360p": [0, 439] };
    items = items.filter(it => {
      if (q && !(it.title || "").toLowerCase().includes(q) && !((it.metadata && it.metadata.title) || "").toLowerCase().includes(q)) return false;
      if (wat === "yes" && !it.watched) return false;
      if (wat === "no" && it.watched) return false;
      if (fav === "yes" && !it.favorite) return false;
      if (fav === "no" && it.favorite) return false;
      const r = it.rating || 0;
      if (rat === "unrated" && r !== 0) return false;
      if (rat === "min1" && r < 1) return false;
      if (rat === "min2" && r < 2) return false;
      if (rat === "exact3" && r < 3) return false;
      if (resB.length) {
        // Gleiche Klassen wie der Server (store/items.go): effektive Höhe =
        // max(Höhe, Breite·9/16), damit Cinemascope im richtigen Bucket landet.
        const eh = Math.max(it.height || 0, Math.floor((it.width || 0) * 9 / 16));
        if (!resB.some(b => { const rg = RES_RANGES[b]; return rg && eh >= rg[0] && eh <= rg[1]; })) return false;
      }
      return true;
    });
    if ($("#sortSelect").value === "shuffle") shuffleInPlace(items);
    $("#searchClear").classList.toggle("hidden", q === "");
    state.playQueue = items;
    state.lastRenderedItems = items;
    if (q) {
      // Bei aktiver Suche: Breadcrumb mit Treffer-Anzahl aktualisieren
      renderBreadcrumb({ searchCount: items.length });
    }
    if (!items.length) {
      grid.innerHTML = q
        ? `<div class="empty">Keine Treffer für „${escapeHTML(q)}".</div>`
        : `<div class="empty">Playlist ist leer. Füge Videos via „📋 Zu Playlist…" im Detail-Dialog hinzu.</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach((it, idx) => frag.appendChild(renderCard(it, { queueIdx: idx })));
    grid.innerHTML = "";
    // Zufalls-Button direkt in der Playlist (zusätzlich zum 🎲 der Werkzeugleiste).
    const plTb = document.createElement("div");
    plTb.className = "subview-toolbar";
    const plRnd = document.createElement("button");
    plRnd.textContent = "🎲 Zufällig abspielen";
    plRnd.title = "Zufälliges Video aus dieser Playlist";
    plRnd.addEventListener("click", playRandom);
    plTb.appendChild(plRnd);
    grid.appendChild(plTb);
    grid.appendChild(frag);
    updateAlphaSidebar();
    return;
  }

  // playlistsRootHasActiveFilter: erkennt, ob in der Playlist-ÜBERSICHT ein
  // Video-Filter gesetzt ist. Nur dann wird auf die Titel-Ansicht über alle
  // Playlists umgeschaltet (siehe Aufrufstelle oben) — ohne Filter bleiben die
  // Playlist-Kacheln der normale Einstieg.
  //
  // `sort:playlists` ist der Merker-Schlüssel der Übersicht; ein davon
  // abweichender Sortiermodus bedeutet, dass der Nutzer bewusst etwas
  // ausgewählt hat.
  function playlistsRootHasActiveFilter() {
    if ($("#searchInput").value.trim()) return true;
    if ($("#watchedFilter").value) return true;
    if (currentFavoriteMode()) return true;
    if (currentRatingFilter()) return true;
    if (state.resBuckets && state.resBuckets.length) return true;
    const sort = $("#sortSelect").value;
    return !!sort && sort !== "title";
  }

  // renderAllPlaylistItemsBranch: alle Titel aus allen sichtbaren Playlists,
  // gefiltert/sortiert wie jede andere Liste. Server-seitig über
  // `playlistId=any` (siehe ItemFilter.AnyPlaylist) — Items, die in mehreren
  // Playlists liegen, erscheinen dank EXISTS nur einmal.
  async function renderAllPlaylistItemsBranch() {
    const params = new URLSearchParams();
    params.set("playlistId", "any");
    params.set("sort", currentSortMode());
    const dir = effectiveSortDir();
    if (dir) params.set("dir", dir);
    const q = $("#searchInput").value.trim();
    if (q) params.set("search", q);
    const wat = $("#watchedFilter").value;
    if (wat) params.set("watched", wat);
    const fav = currentFavoriteMode();
    if (fav) params.set("favorite", fav);
    applyResolutionFilter(params);
    applyRatingFilter(params);
    applyPlaylistFilter(params);

    let items = [];
    try { items = await api(`/api/items?${params}`); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;

    if ($("#sortSelect").value === "shuffle") shuffleInPlace(items);
    $("#searchClear").classList.toggle("hidden", q === "");
    renderBreadcrumb({ playlistsRoot: true, searchCount: items.length });
    state.playQueue = items;
    state.lastRenderedItems = items;
    if (!items.length) {
      grid.innerHTML = `<div class="empty">Keine Titel in den Playlists entsprechen dem Filter.</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    items.forEach((it, idx) => frag.appendChild(renderCard(it, { queueIdx: idx })));
    grid.innerHTML = "";
    grid.appendChild(frag);
    updateAlphaSidebar();
    return;
  }

  async function renderPlaylistsRootBranch() {
    let pls = [];
    // Nur Video-Playlists: Musik-Playlists gibt es nur in der Musik-Bibliothek
    // (seit 1.6.35; vorher zeigte die Übersicht alles).
    try { pls = await api("/api/playlists?kind=video"); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    renderBreadcrumb({ playlistsRoot: true, searchCount: pls.length });
    // Für die A–Z-Leiste: Playlist-Namen wie Ordnerkacheln behandeln.
    state.lastRenderedItems = [];
    state.lastRenderedFolders = pls;
    // Toolbar oberhalb des Grids mit "+ Neue Playlist"-Button
    grid.innerHTML = "";
    const toolbar = document.createElement("div");
    toolbar.className = "subview-toolbar";
    const addBtn = document.createElement("button");
    addBtn.className = "primary";
    addBtn.textContent = "+ Neue Playlist";
    addBtn.addEventListener("click", openPlaylistsManager);
    toolbar.appendChild(addBtn);
    const mgr = document.createElement("button");
    mgr.textContent = "Verwalten";
    mgr.addEventListener("click", openPlaylistsManager);
    toolbar.appendChild(mgr);
    const rnd = document.createElement("button");
    rnd.textContent = "🎲 Zufällig abspielen";
    rnd.title = "Zufälliges Video aus irgendeiner Playlist";
    rnd.addEventListener("click", playRandom);
    toolbar.appendChild(rnd);
    grid.appendChild(toolbar);
    if (!pls.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = 'Noch keine Playlists angelegt. Klicke oben auf "+ Neue Playlist".';
      grid.appendChild(empty);
      updateAlphaSidebar();
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "subview-grid";
    for (const p of pls) wrap.appendChild(renderPlaylistCard(p));
    grid.appendChild(wrap);
    updateAlphaSidebar();
    return;
  }

  async function renderCollectionsBranch() {
    const searchQ = $("#searchInput").value.trim();
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    // Geöffnete Collection: alle TMDB-Parts (eigene + fehlende) nebeneinander.
    if (state.currentCollection) {
      let parts = [];
      try { parts = await api(`/api/collections/${state.currentCollection.id}/items`); }
      catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      // Suche: Titel der Parts filtern
      if (searchQ) {
        const q = searchQ.toLowerCase();
        parts = parts.filter(p => {
          const t = (p.title || (p.item && p.item.title) || (p.metadata && p.metadata.title) || "").toLowerCase();
          return t.includes(q);
        });
      }
      renderBreadcrumb({ collectionName: state.currentCollection.name, searchCount: parts.length });
      if (!parts.length) {
        grid.innerHTML = searchQ
          ? `<div class="empty">Keine Treffer für „${escapeHTML(searchQ)}" in dieser Sammlung.</div>`
          : `<div class="empty">Keine Filme in dieser Sammlung.</div>`;
        return;
      }
      // Wenn die erste Zeile "owned" als Schlüssel hat → Parts-Antwort (mit Fehlt-Markern),
      // sonst Fallback (normale Item-Liste für noch nicht gefetchte Collections).
      const isParts = parts[0] && (parts[0].owned !== undefined);
      // Chronologisch nach Release-Datum sortieren
      parts.sort((a, b) => {
        const ay = isParts ? (a.releaseDate || "9999") : String((a.metadata && a.metadata.year) || 9999);
        const by = isParts ? (b.releaseDate || "9999") : String((b.metadata && b.metadata.year) || 9999);
        return ay.localeCompare(by);
      });
      // Per-User ausgeblendete Parts filtern (außer im Debug-/Toggle-Modus)
      const hiddenCount = isParts ? parts.filter(p => p.hidden).length : 0;
      const visibleParts = isParts && !state.showHiddenParts
        ? parts.filter(p => !p.hidden)
        : parts;
      state.lastRenderedItems = isParts
        ? visibleParts.filter(p => p.owned).map(p => ({ id: p.itemId, metadataId: p.metadataId }))
        : parts;
      const frag = document.createDocumentFragment();
      for (const p of visibleParts) {
        if (isParts) frag.appendChild(renderCollectionPartCard(p, state.currentCollection.id));
        else frag.appendChild(renderCard(p));
      }
      grid.innerHTML = "";
      grid.appendChild(frag);
      // Footer: wenn es ausgeblendete Parts gibt, Toggle-Link zum Wiederanzeigen.
      if (hiddenCount > 0) {
        const footer = document.createElement("div");
        footer.className = "collection-hidden-footer";
        const label = state.showHiddenParts
          ? `${hiddenCount} ausgeblendet · nur Standard zeigen`
          : `${hiddenCount} ausgeblendet · alle anzeigen`;
        footer.innerHTML = `<button class="link-btn" type="button">${label}</button>`;
        footer.querySelector("button").addEventListener("click", () => {
          state.showHiddenParts = !state.showHiddenParts;
          loadItems();
        });
        grid.appendChild(footer);
      }
      return;
    }
    // Root-Liste: alle Sammlungen als Kacheln
    let cols = [];
    try { cols = await api("/api/collections"); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    // Suche: Collection-Name filtern
    if (searchQ) {
      const q = searchQ.toLowerCase();
      cols = cols.filter(c => (c.name || "").toLowerCase().includes(q));
    }
    renderBreadcrumb({ collectionsRoot: true, searchCount: cols.length });
    if (!cols.length) {
      grid.innerHTML = searchQ
        ? `<div class="empty">Keine Sammlungen für „${escapeHTML(searchQ)}".</div>`
        : `<div class="empty">Noch keine Sammlungen gefunden. Scanne eine Film-Bibliothek und TMDB markiert Filme mit ihrer Collection (z. B. James Bond).</div>`;
      return;
    }
    // Für Alphabet-Sidebar: als „Items" mit .title = c.name mappen, damit
    // updateAlphaSidebar/jumpToLetter Sprungziele findet (Cards haben
    // data-item-id="col-<id>", das wird vom Jumper verwendet).
    state.lastRenderedItems = cols.map(c => ({ id: `col-${c.id}`, title: c.name }));
    const frag = document.createDocumentFragment();
    for (const c of cols) frag.appendChild(renderCollectionCard(c));
    grid.innerHTML = "";
    grid.appendChild(frag);
    updateAlphaSidebar();
    return;
  }

  async function renderPersonFilterBranch() {
    // Innerhalb einer Show-Sammelkachel: die Episoden stehen schon fest (kein
    // erneuter Server-Call), nur die zur Person passenden Folgen dieser Serie.
    if (state.personFilterShow) {
      const showState = state.personFilterShow;
      renderBreadcrumb({ personFilterShow: showState });
      grid.innerHTML = "";
      const mergedEpisodes = groupVariants(showState.episodes);
      state.lastRenderedItems = mergedEpisodes;
      const eg = document.createElement("div");
      eg.className = "subview-grid";
      for (const ep of mergedEpisodes) eg.appendChild(renderCard(ep));
      grid.appendChild(eg);
      return;
    }
    const searchQ = $("#searchInput").value.trim();
    const p = new URLSearchParams({
      personId: String(state.personFilter.tmdbId),
      sort: "title",  // Server-Sort ist egal — wir re-sortieren client-seitig.
    });
    if (searchQ) p.set("search", searchQ);
    const watched = $("#watchedFilter").value; if (watched) p.set("watched", watched);
    const fav = currentFavoriteMode(); if (fav) p.set("favorite", fav);
    applyResolutionFilter(p);
    applyGenreFilter(p);
    applyRatingFilter(p);
    applyPlaylistFilter(p);
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    let items = [], person = null;
    try {
      [items, person] = await Promise.all([
        apiGetCached(`/api/items?${p}`),
        api(`/api/person/${state.personFilter.tmdbId}`).catch(() => null),
      ]);
    } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;

    const ownedMoviesRaw = items.filter(x => x.metadata && x.metadata.tmdbType === "movie");
    const episodes = items.filter(x => x.metadata && x.metadata.tmdbType === "episode");

    // Filme nach metadata.tmdbId indizieren (nach groupVariants: 1 Kachel/Film).
    const mergedMovies = groupVariants(ownedMoviesRaw);
    const ownedMovieByTmdb = new Map();
    for (const m of mergedMovies) {
      const tid = m.metadata && m.metadata.tmdbId;
      if (tid) ownedMovieByTmdb.set(tid, m);
    }
    // Episoden → pro Show (Parent-Show-tmdbId) eine Sammelkachel.
    const showsMap = new Map();
    for (const ep of episodes) {
      const folder = (ep.relPath || "").split("/")[0] || "";
      const showTid = (ep.metadata && ep.metadata.parentId) || 0;
      const key = showTid || `${ep.libraryId}|${folder}`;
      if (!showsMap.has(key)) {
        showsMap.set(key, {
          libraryId: ep.libraryId, folder,
          showParentId: showTid, fallbackThumbId: ep.id, count: 0, episodes: [],
        });
      }
      const entry = showsMap.get(key);
      entry.count++;
      entry.episodes.push(ep);
    }


    renderBreadcrumb({ searchCount: mergedMovies.length + showsMap.size });
    grid.innerHTML = "";
    const frag = document.createDocumentFragment();
    if (person && (person.name || person.biography)) frag.appendChild(renderPersonHeader(person));

    // Volle Filmografie von TMDB: owned = echte Kachel, sonst ausgegraut.
    // User-Wunsch 2026-09-20: "Es sollen immer alle Treffer von Filmen und
    // Serien aufgezeigt werden, aber Kategorisiert. Also Erst Filme (mit
    // Überschrift) und dann extra Bereich mit Überschrift Serien." — vorher
    // lag hier EINE gemischte "🎞 Filmografie"-Kachelreihe in TMDB-Karriere-
    // Reihenfolge (Filme und Serien beliebig durchmischt), das entsprach
    // nicht mehr dem Wunsch nach fester Zwei-Sektionen-Gliederung. Jetzt:
    // Filmografie nach mediaType aufgeteilt, jede Hälfte in ihrer eigenen
    // Sektion mit eigener Überschrift — Reihenfolge INNERHALB einer Sektion
    // bleibt die TMDB-Karriere-Reihenfolge.
    if (person && Array.isArray(person.filmography) && person.filmography.length) {
      const ownedOnly = !!state.personOwnedOnly;
      const movieCredits = person.filmography.filter(cr => cr.mediaType === "movie");
      const tvCredits = person.filmography.filter(cr => cr.mediaType === "tv");
      const usedMovie = new Set(), usedShow = new Set();
      const rendered = [];

      const toggleRow = document.createElement("div");
      toggleRow.className = "person-toggle-row";
      const toggleBtn = document.createElement("button");
      toggleBtn.className = "person-owned-toggle" + (ownedOnly ? " is-on" : "");
      toggleBtn.textContent = ownedOnly ? "☑ Nur Treffer" : "☐ Nur Treffer";
      toggleBtn.title = "Nicht vorhandene Filmografie-Einträge ausblenden";
      toggleBtn.addEventListener("click", () => {
        state.personOwnedOnly = !state.personOwnedOnly;
        try { localStorage.setItem("personOwnedOnly", state.personOwnedOnly ? "1" : "0"); } catch {}
        loadItems();
      });
      toggleRow.appendChild(toggleBtn);
      frag.appendChild(toggleRow);

      if (movieCredits.length || mergedMovies.length) {
        const h = document.createElement("h2");
        h.className = "person-section-title";
        h.textContent = `🎬 Filme · ${movieCredits.length || mergedMovies.length}`;
        frag.appendChild(h);
        const g = document.createElement("div");
        g.className = "subview-grid";
        for (const cr of movieCredits) {
          const owned = ownedMovieByTmdb.get(cr.tmdbId);
          if (owned) { g.appendChild(renderCard(owned)); usedMovie.add(cr.tmdbId); rendered.push(owned); }
          else if (!ownedOnly) g.appendChild(renderPersonFilmCard(cr));
        }
        for (const m of mergedMovies) {
          const tid = m.metadata && m.metadata.tmdbId;
          if (!tid || !usedMovie.has(tid)) { g.appendChild(renderCard(m)); rendered.push(m); }
        }
        frag.appendChild(g);
      }

      if (tvCredits.length || showsMap.size) {
        const h = document.createElement("h2");
        h.className = "person-section-title";
        h.textContent = `📺 Serien · ${tvCredits.length || showsMap.size}`;
        frag.appendChild(h);
        const g = document.createElement("div");
        g.className = "subview-grid";
        for (const cr of tvCredits) {
          const owned = showsMap.get(cr.tmdbId);
          if (owned) { g.appendChild(renderPersonShowCard(owned)); usedShow.add(cr.tmdbId); }
          else if (!ownedOnly) g.appendChild(renderPersonFilmCard(cr));
        }
        for (const [k, sh] of showsMap) {
          if (!usedShow.has(k)) g.appendChild(renderPersonShowCard(sh));
        }
        frag.appendChild(g);
      }

      state.lastRenderedItems = rendered;
      grid.appendChild(frag);
      return;
    }


    // Fallback (TMDB aus / keine Filmografie): nur die owned Treffer wie bisher.
    if (!mergedMovies.length && !showsMap.size) {
      frag.appendChild(Object.assign(document.createElement("div"),
        { className: "empty", textContent: `Keine Videos mit ${state.personFilter.name} gefunden.` }));
      grid.appendChild(frag);
      return;
    }
    state.lastRenderedItems = mergedMovies;
    if (mergedMovies.length) {
      const h = document.createElement("h2");
      h.className = "person-section-title";
      h.textContent = `🎬 Filme · ${mergedMovies.length}`;
      frag.appendChild(h);
      const mg = document.createElement("div");
      mg.className = "subview-grid";
      for (const m of mergedMovies) mg.appendChild(renderCard(m));
      frag.appendChild(mg);
    }
    if (showsMap.size) {
      const h = document.createElement("h2");
      h.className = "person-section-title";
      h.textContent = `📺 Serien · ${showsMap.size}`;
      frag.appendChild(h);
      const sg = document.createElement("div");
      sg.className = "subview-grid";
      for (const s of showsMap.values()) sg.appendChild(renderPersonShowCard(s));
      frag.appendChild(sg);
    }
    grid.appendChild(frag);
    return;
  }

  async function renderMultiversionBranch() {
    const searchQ = $("#searchInput").value.trim();
    const p = new URLSearchParams({ libraryId: state.currentLibrary, sort: "title", dir: "asc" });
    if (state.currentFolder) p.set("folder", state.currentFolder);
    if (searchQ) p.set("search", searchQ);
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    let items = [];
    try {
      items = await apiGetCached(`/api/items?${p}`);
    } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    items = items.filter(it => (it.variantCount || 0) >= 2);
    const merged = groupVariants(items);
    applyNaturalTitleSort(merged);
    renderBreadcrumb({ searchCount: merged.length, multiVersionView: true });
    if (!merged.length) {
      grid.innerHTML = `<div class="empty">Keine Titel mit mehreren Versionen gefunden. ✓</div>`;
      return;
    }
    state.lastRenderedItems = merged;
    const frag = document.createDocumentFragment();
    merged.forEach(it => frag.appendChild(renderCard(it)));
    grid.innerHTML = "";
    grid.appendChild(frag);
    return;
  }

  async function renderSimNamesBranch() {
    const searchQ = $("#searchInput").value.trim();
    const p = new URLSearchParams({});
    if (state.currentFolder) p.set("folder", state.currentFolder);
    let items = [];
    try {
      items = await apiGetCached(`/api/libraries/${state.currentLibrary}/similar-names?${p}`);
    } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    if (searchQ) {
      const q = searchQ.toLowerCase();
      items = items.filter(it => (it.title || "").toLowerCase().includes(q)
        || (it.relPath || "").toLowerCase().includes(q)
        || (it.dupeOtherPaths || []).some(pp => pp.toLowerCase().includes(q)));
    }
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    // Nach normalisiertem Dateinamen gruppieren, damit ein Paar/Cluster
    // nebeneinander steht.
    const normName = s => (s || "").split("/").pop().toLowerCase()
      .replace(/\.[a-z0-9]{2,4}$/, "").replace(/\s*\(\d{1,2}\)\s*$/, "")
      .replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();
    items.sort((a, b) => normName(a.relPath).localeCompare(normName(b.relPath))
      || (a.relPath || "").localeCompare(b.relPath || ""));
    renderBreadcrumb({ searchCount: items.length, simNamesView: true });
    if (!items.length) {
      grid.innerHTML = `<div class="empty">Keine ähnlich benannten Dateien mit gleicher Auflösung + Länge gefunden. ✓</div>`;
      return;
    }
    state.lastRenderedItems = items;
    const frag = document.createDocumentFragment();
    items.forEach(it => frag.appendChild(renderCard(it)));
    grid.innerHTML = "";
    grid.appendChild(frag);
    return;
  }

  async function renderSuspiciousBranch() {
    const searchQ = $("#searchInput").value.trim();
    let items = [];
    try {
      items = await apiGetCached(`/api/items/suspicious?libraryId=${state.currentLibrary}`);
    } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    if (searchQ) {
      const q = searchQ.toLowerCase();
      items = items.filter(it => (it.title || "").toLowerCase().includes(q)
        || ((it.metadata && it.metadata.title) || "").toLowerCase().includes(q)
        || (it.relPath || "").toLowerCase().includes(q));
    }
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    renderBreadcrumb({ searchCount: items.length });
    if (!items.length) {
      grid.innerHTML = `<div class="empty">Keine verdächtigen Zuordnungen gefunden. ✓</div>`;
      return;
    }
    // Nach Folder sortieren, damit ähnlich benannte nebeneinander landen
    items.sort((a, b) => (a.relPath || "").localeCompare(b.relPath || ""));
    state.lastRenderedItems = items;
    const frag = document.createDocumentFragment();
    items.forEach(it => frag.appendChild(renderCard(it)));
    grid.innerHTML = "";
    grid.appendChild(frag);
    return;
  }

  async function renderInterlacedBranch() {
    const searchQ = $("#searchInput").value.trim();
    const p = new URLSearchParams({
      libraryId: state.currentLibrary,
      interlaced: "yes",
      sort: "title",
      dir: "asc",
    });
    if (searchQ) p.set("search", searchQ);
    const watched = $("#watchedFilter").value; if (watched) p.set("watched", watched);
    const fav = currentFavoriteMode(); if (fav) p.set("favorite", fav);
    applyResolutionFilter(p);
    applyGenreFilter(p);
    applyRatingFilter(p);
    applyPlaylistFilter(p);
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    let items = [];
    try { items = await apiGetCached(`/api/items?${p}`); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    renderBreadcrumb({ searchCount: items.length, interlacedView: true });
    if (!items.length) {
      grid.innerHTML = `<div class="empty">Keine interlaced-Items gefunden. ✓<br><span class="hint">Hinweis: Damit der Filter alte Files erkennt, ist einmal ein <strong>Force-Scan</strong> der Bibliothek nötig.</span></div>`;
      return;
    }
    items.sort((a, b) => (a.relPath || "").localeCompare(b.relPath || ""));
    state.lastRenderedItems = items;
    const frag = document.createDocumentFragment();
    items.forEach(it => frag.appendChild(renderCard(it)));
    grid.innerHTML = "";
    grid.appendChild(frag);
    return;
  }

  async function renderDuplicatesBranch() {
    const searchQ = $("#searchInput").value.trim();
    const currentLib = state.libraries.find(l => l.id == state.currentLibrary);
    const currentKind = currentLib ? currentLib.kind : null;
    // Privat-Libraries haben normalerweise keine TMDB/Custom-Zuordnung
    // (metadata_id meist NULL) — die metadata_id-basierte Erkennung unten
    // findet dort praktisch nie etwas. Stattdessen Datei-basiert erkennen
    // (gleiche Größe + Laufzeit = mit hoher Sicherheit dieselbe Datei
    // zweimal vorhanden), gescoped auf DIESE Library + aktuellen Ordner
    // (Scope "nur nach unten flach", wie die anderen Flat-Sorts).
    const isFileDupes = currentKind === "private";
    let items = [];
    if (isFileDupes) {
      const p = new URLSearchParams({
        libraryId: state.currentLibrary,
        fileDuplicates: "yes",
        sort: "title",
        dir: "asc",
      });
      if (state.currentFolder) p.set("folder", state.currentFolder);
      if (searchQ) p.set("search", searchQ);
      $("#searchClear").classList.toggle("hidden", searchQ === "");
      try { items = await apiGetCached(`/api/items?${p}`); }
      catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      items.sort((a, b) => {
        if (a.sizeBytes !== b.sizeBytes) return a.sizeBytes - b.sizeBytes;
        return (a.relPath || "").localeCompare(b.relPath || "");
      });
    } else {
      // Duplikate-Modus (Filme/Serien): zeige alle Versionen eines duplizierten
      // Items als eigene Kachel — aber nur aus Bibliotheken mit demselben
      // „kind" wie die gerade aktive (Bluray + Filme zusammen wenn beide
      // movies, Serien separat). Sonst würde z.B. in Bluray ein Episoden-
      // Duplikat aus „Serien" mit auftauchen. Bewusst library-übergreifend,
      // nicht folder-gescoped (Filme/Serien haben keine sinnvolle
      // "gleicher Ordner"-Grenze für Duplikate).
      const sameKindLibIds = new Set(
        state.libraries.filter(l => l.kind === currentKind).map(l => l.id)
      );
      const p = new URLSearchParams({
        duplicates: "yes",
        sort: "title",
        dir: "asc",
      });
      if (searchQ) p.set("search", searchQ);
      $("#searchClear").classList.toggle("hidden", searchQ === "");
      try { items = await apiGetCached(`/api/items?${p}`); }
      catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      // Filter auf Libraries gleichen Kinds (siehe Kommentar oben).
      items = items.filter(it => sameKindLibIds.has(it.libraryId));
      // Server zählt Duplikate global — wenn zwei Versionen library-übergreifend
      // existieren aber durch den Kind-Filter rausfallen, ist eine ggf. allein.
      // Solche „nicht-mehr-doppelten" Items entfernen, damit keine 1er-Kacheln
      // im Duplikate-View landen.
      const cnt = new Map();
      for (const it of items) cnt.set(it.metadataId, (cnt.get(it.metadataId) || 0) + 1);
      items = items.filter(it => (cnt.get(it.metadataId) || 0) >= 2);
      items.sort((a, b) => {
        if (a.metadataId !== b.metadataId) return a.metadataId - b.metadataId;
        return (a.relPath || "").localeCompare(b.relPath || "");
      });
    }
    renderBreadcrumb({ searchCount: items.length, duplicatesView: true, duplicatesKind: currentKind, fileDupes: isFileDupes });
    if (!items.length) {
      grid.innerHTML = `<div class="empty">Keine Duplikate gefunden.</div>`;
      return;
    }
    state.lastRenderedItems = items;
    const frag = document.createDocumentFragment();
    items.forEach(it => frag.appendChild(renderCard(it)));
    grid.innerHTML = "";
    grid.appendChild(frag);
    return;
  }

  async function renderFavoritesFlatBranch() {
    const searchQ = $("#searchInput").value.trim();
    const p = new URLSearchParams({
      libraryId: state.currentLibrary,
      favorite: currentFavoriteMode(),
      sort: currentSortMode(),
      dir: effectiveSortDir(),
    });
    // In einem Unterordner: nur diesen Ordner (rekursiv) flach zeigen.
    if (state.currentFolder) p.set("folder", state.currentFolder);
    if (searchQ) p.set("search", searchQ);
    const watched = $("#watchedFilter").value; if (watched) p.set("watched", watched);
    applyResolutionFilter(p);
    applyGenreFilter(p);
    applyRatingFilter(p);
    applyPlaylistFilter(p);
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    let items = [];
    try { items = await apiGetCached(`/api/items?${p}`); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    renderBreadcrumb({ searchCount: items.length, favoriteView: true });
    if (!items.length) {
      const scope = state.currentFolder ? "in diesem Ordner" : "in dieser Bibliothek";
      grid.innerHTML = `<div class="empty">Keine Favoriten ${scope}.</div>`;
      return;
    }
    const merged = groupVariants(items);
    applyNaturalTitleSort(merged);
    state.lastRenderedItems = merged;
    const frag = document.createDocumentFragment();
    merged.forEach(it => frag.appendChild(renderCard(it)));
    grid.innerHTML = "";
    grid.appendChild(frag);
    return;
  }

  async function renderFlatSortLibraryBranch() {
    const searchQ = $("#searchInput").value.trim();
    const p = new URLSearchParams({
      libraryId: state.currentLibrary,
      sort: flatSort,
      dir: effectiveSortDir(),
    });
    // In einem Unterordner: nur diesen Ordner (rekursiv) flach zeigen.
    if (state.currentFolder) p.set("folder", state.currentFolder);
    if (searchQ) p.set("search", searchQ);
    const watched = $("#watchedFilter").value; if (watched) p.set("watched", watched);
    applyResolutionFilter(p);
    applyGenreFilter(p);
    applyRatingFilter(p);
    applyPlaylistFilter(p);
    $("#searchClear").classList.toggle("hidden", searchQ === "");
    let items = [];
    try { items = await apiGetCached(`/api/items?${p}`); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    renderBreadcrumb({ searchCount: items.length, flatSortView: flatSort });
    // Bilder (Bibliotheken mit "🖼 Bilder"): auch in den Flat-Sortierungen die Bilder
    // dieses Ordners und Bild-Ordner (ohne Videos) zeigen — sonst wirkte ein reiner
    // Bilder-Ordner leer („Keine Videos in diesem Ordner"). Nicht bei Suche.
    let flatImgs = [];
    let flatImgFolders = [];
    const flatLib = state.libraries.find(l => l.id == state.currentLibrary);
    if (flatLib && flatLib.imagesEnabled && !searchQ && !currentPlaylistFilter()) {
      const lid = state.currentLibrary;
      const parentQS = state.currentFolder ? `&parent=${encodeURIComponent(state.currentFolder)}` : "";
      try {
        [flatImgs, flatImgFolders] = await Promise.all([
          api(`/api/libraries/${lid}/images?folder=${encodeURIComponent(state.currentFolder || "")}`),
          api(`/api/libraries/${lid}/folders?images=1${parentQS}`),
        ]);
      } catch (e) { flatImgs = []; flatImgFolders = []; }
      flatImgFolders = (flatImgFolders || []).filter(f => !f.itemCount && f.imageCount);
      if (stale()) return;
    }
    if (!items.length && !flatImgs.length && !flatImgFolders.length) {
      const scope = state.currentFolder ? "in diesem Ordner" : "in dieser Bibliothek";
      const msg = flatSort === "played" ? `Noch nichts abgespielt ${scope}.` : `Keine Videos ${scope}.`;
      grid.innerHTML = `<div class="empty">${msg}</div>`;
      return;
    }
    const merged = groupVariants(items);
    state.lastRenderedItems = merged;
    const frag = document.createDocumentFragment();
    flatImgFolders.forEach(f => frag.appendChild(renderFolderCard(f)));
    merged.forEach(it => frag.appendChild(renderCard(it)));
    flatImgs.forEach((im, i) => frag.appendChild(renderImageCard(im, i, flatImgs)));
    grid.innerHTML = "";
    grid.appendChild(frag);
    // Fehlende Folgen je Kommissar (Tatort-Katalog, seit 1.4.65) — die
    // Kommissar-Ansicht läuft standardmäßig über „Veröffentlicht" = hier.
    if (!currentPlaylistFilter()) applyCatalogGaps(grid, stale);
    return;
  }

  async function renderMusicLibraryBranch() {
    const musicSearchQ = $("#searchInput").value.trim();
    $("#searchClear").classList.toggle("hidden", musicSearchQ === "");
    // "Alle Titel": flache Liste ALLER Tracks der Bibliothek (Artist/Album/
    // Titel/letzte Wiedergabe), unabhängig von der Album-Gruppierung —
    // nutzt den ganz normalen /api/items-Endpoint (der liefert artist/album/
    // trackNo/lastPlayedAt für Musik-Items bereits generisch mit). Eine
    // Suche filtert hier ganz normal die flache Track-Liste.
    // "Zuletzt abgespielt"/"Hinzugefügt"/"Laufzeit"/"Nur Favoriten" ergeben in
    // der Album-Gruppierung keinen Sinn (die sortiert immer nach Künstler/
    // Album) — aktivieren deshalb automatisch dieselbe flache Ansicht wie
    // "Alle Titel" (User-Bericht 2026-09-04: diese Modi zeigten vorher ein
    // falsches Kachel-Grid, das die Listenansicht ignorierte; Favoriten sind
    // dabei bereits durch libraryId auf DIESE Musik-Bibliothek beschränkt,
    // erscheinen also nie zusammen mit Film-Favoriten).
    const musicFavActive = currentFavoriteMode() === "yes";
    // "Nur Favoriten" bezieht sich in der normalen Album-Übersicht auf
    // favorisierte ALBEN (eigener Favorit, siehe toggleAlbumFavorite/
    // user_music_album_favorites) — NICHT auf einzelne favorisierte Tracks.
    // Vorher landete jede Auswahl von "Nur Favoriten" ausnahmslos in der
    // flachen Track-Liste (favorite=yes auf Item-Ebene), wodurch ein
    // favorisiertes ALBUM dort nie auftauchte (User-Bericht 2026-09-04:
    // "Favoriten klappt bei Alben nicht. Wird zwar angezeigt, aber der
    // Filter findet das Album trotzdem nicht"). Nur wenn der User zusätzlich
    // explizit "Alle Titel" aktiviert hat, ist die flache Track-Filterung
    // gemeint (dort favorisiert man einzelne Songs, siehe "fav"-Spalte).
    if (state.musicAllTracks || FLAT_SORTS.has(flatSort)) {
      let tracks;
      try {
        const p = new URLSearchParams({
          libraryId: state.currentLibrary,
          sort: currentSortMode(),
          dir: effectiveSortDir(),
        });
        if (musicFavActive) p.set("favorite", "yes");
        if (musicSearchQ) p.set("search", musicSearchQ);
        applyGenreFilter(p);
        tracks = await api(`/api/items?${p}`);
      } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      renderBreadcrumb(musicSearchQ ? { searchCount: tracks.length } : {});
      renderAllTracksList(grid, tracks, musicSearchQ ? `Keine Treffer für „${musicSearchQ}".` : undefined);
      return;
    }
    if (musicFavActive) {
      let favAlbums;
      try {
        favAlbums = await api(`/api/libraries/${state.currentLibrary}/albums?${musicGenreQS()}`);
      } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      favAlbums = favAlbums.filter(a => a.favorite);
      if (musicSearchQ) {
        const q = musicSearchQ.toLowerCase();
        favAlbums = favAlbums.filter(a => (a.album || "").toLowerCase().includes(q) || (a.artist || "").toLowerCase().includes(q));
      }
      renderBreadcrumb({ favoriteView: true });
      if (!favAlbums.length) {
        grid.innerHTML = `<div class="empty">Keine favorisierten Alben in dieser Bibliothek.</div>`;
        return;
      }
      renderAlbumTiles(grid, favAlbums, state.musicListView);
      return;
    }
    if (state.currentAlbum != null) {
      let data;
      try { data = await api(`/api/albums/${state.currentAlbum}`); }
      catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      // Suche INNERHALB eines geöffneten Albums filtert die Tracklist nach
      // Titel — client-seitig, das Album selbst ist bereits geladen.
      if (musicSearchQ) {
        const q = musicSearchQ.toLowerCase();
        data = { ...data, tracks: (data.tracks || []).filter(t => (t.title || "").toLowerCase().includes(q)) };
      }
      renderBreadcrumb({ musicAlbumView: data.album || {} });
      renderAlbumTracks(grid, data, state.musicListView);
      return;
    }
    // Eine aktive Suche zeigt die TREFFER-TITEL selbst als flache Liste
    // (Titel/Künstler/Album), nicht nur die enthaltenden Alben als Kacheln
    // (User-Report 2026-09-12: "man kann nicht nach Titeln suchen ... es
    // soll der Titel als Treffer angezeigt werden"). Bisher bündelte eine
    // Suche — analog zur Serien-Bündelung im normalen Grid — zu ganzen
    // Album-Kacheln (User-Wunsch 2026-09-04), was einen Titel-Treffer
    // nirgends als solchen zeigte, nur das umgebende Album. Nutzt denselben
    // Zeilen-Renderer wie „Alle Titel" (`renderAllTracksList`).
    if (musicSearchQ) {
      let matches, allAlbums;
      try {
        const p = new URLSearchParams({
          libraryId: state.currentLibrary,
          search: musicSearchQ,
          sort: currentSortMode(),
          dir: effectiveSortDir(),
        });
        applyGenreFilter(p);
        [matches, allAlbums] = await Promise.all([
          api(`/api/items?${p}`),
          api(`/api/libraries/${state.currentLibrary}/albums?${musicGenreQS()}`),
        ]);
      } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
      if (stale()) return;
      renderBreadcrumb({ searchCount: matches.length });
      renderMusicSearchResults(grid, musicSearchQ, allAlbums, matches);
      return;
    }
    let albums;
    try { albums = await api(`/api/libraries/${state.currentLibrary}/albums?${musicGenreQS()}`); }
    catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
    if (stale()) return;
    renderBreadcrumb({});
    renderAlbumTiles(grid, albums, state.musicListView);
    return;
  }

  async function renderDefaultLibraryGrid() {
  const searchQ = $("#searchInput").value.trim();
  const params = new URLSearchParams({
    libraryId: state.currentLibrary,
    search: searchQ,
    sort,
    dir: effectiveSortDir(),
  });
  const watched = $("#watchedFilter").value;
  if (watched) params.set("watched", watched);
  const fav = currentFavoriteMode();
  if (fav) params.set("favorite", fav);
  const match = matchMode;
  if (match) params.set("match", match);
  applyResolutionFilter(params);
  applyGenreFilter(params);
  applyRatingFilter(params);
  applyPlaylistFilter(params);
  // Clear-X nur sichtbar bei nicht-leerem Suchfeld
  $("#searchClear").classList.toggle("hidden", searchQ === "");

  let folders = [];
  let items = [];
  // fuzzyExtraCount/state.fuzzySearchParams: siehe "🔍 N weitere Treffer"-
  // Button unten. Default "kein Fuzzy-Angebot" — wird nur im searching-Zweig
  // unten überschrieben, alle anderen Zweige laufen nie über die Suche.
  let fuzzyExtraCount = 0;
  state.fuzzySearchParams = null;

  const searching = $("#searchInput").value.trim() !== "";
  // Filter zählen zur "Treffer-Anzeige" genauso wie die Suche
  const filterActive = searching
    || !!$("#watchedFilter").value
    || !!currentRatingFilter()
    || !!currentPlaylistFilter()
    || !!currentFavoriteMode()
    || !!currentMatchMode()
    || state.resBuckets.size > 0
    || state.genreFilter.size > 0;
  // Flat-View: wenn Toggle aktiv ODER Movies-Library (keine Ordner-Struktur)
  // ODER aktiver Filter ODER Sort=Zufällig (sonst würden im Library-Root nur
  // Folder-Kacheln + Direkt-Root-Files gemischt werden — der User erwartet
  // aber, dass „Zufällig" wirklich aus allen Videos der Library/des Folders
  // wählt, rekursiv).
  const isShuffle = $("#sortSelect").value === "shuffle";
  // Bilder-Bibliotheken: Flach-Ansicht (pro Browser gespeichert!) würde alle
  // Bild-Ordner ausblenden — dort zählt immer die Ordner-Struktur.
  const imagesLib = !!(lib && lib.imagesEnabled && lib.kind !== "music");
  const flatView = ((state.flatView || (lib && lib.kind === "movies")) && !imagesLib) || isShuffle;
  // Playlist-Filter: immer flach über den aktuellen Ordner samt Unterordnern —
  // Ordner-Kacheln ließen sich nicht danach filtern.
  const plFilter = !!currentPlaylistFilter();
  if (searching || flatView || plFilter) {
    // Bei aktiver Suche IM Subfolder: Suche auf diesen Folder + Subfolder
    // beschränken (Server-Filter `folder=<path>` matcht rekursiv via LIKE).
    // Im Library-Root oder Flat-View suchen wir die ganze Library.
    // Bei Shuffle in einem Subfolder: ebenfalls auf diesen Folder begrenzen,
    // damit „Zufällig in /Sterne" nicht in die ganze Library spillt.
    if ((searching || isShuffle || plFilter) && state.currentFolder) {
      params.set("folder", state.currentFolder);
    }
    if (searching) {
      // Ungecacht (fetchItemsWithMeta), damit der X-Fuzzy-Extra-Count-Header
      // ausgewertet werden kann — der bestehende 30s-Items-Cache hält nur
      // das rohe Array. state.fuzzySearchParams merkt sich die exakten
      // Parameter dieser Suche für den "N weitere Treffer"-Button
      // (loadMoreFuzzySearchResults(), siehe unten).
      const meta = await fetchItemsWithMeta(`/api/items?${params}`);
      items = meta.data;
      fuzzyExtraCount = meta.fuzzyExtraCount;
      state.fuzzySearchParams = new URLSearchParams(params);
      // Rohe, ungebündelte Treffer dieser exakten Suche — Dedup-Basis für
      // loadMoreFuzzySearchResults() (siehe dort). state.lastRenderedItems
      // enthält im Such-Modus NUR die "rest"-Items (appendSearchResultCards
      // bündelt Episoden zu Serien-Sammelkacheln und lässt diese IDs außen
      // vor), wäre also als Dedup-Quelle unvollständig.
      state.lastSearchRawItems = items;
    } else {
      items = await apiGetCached(`/api/items?${params}`);
    }
  } else if (state.currentFolder === null) {
    // Library-Root: Folders + Root-Items
    params.set("folder", "/");
    // Bei aktivem „Ohne TMDB-Zuordnung"-Filter: nur Folder mit ≥1 unmatched
    // Item zurückgeben (siehe SubfoldersAtFiltered im Store). Sonst werden im
    // TV-Library-Root komplett ungemappte Serien überhaupt nicht sichtbar,
    // weil die Episoden in Subfoldern liegen und der Items-Filter dort nicht greift.
    const imgQS = (lib && lib.imagesEnabled) ? "images=1" : "";
    const folderQS = (match || imgQS) ? "?" + [match ? `match=${match}` : "", imgQS].filter(Boolean).join("&") : "";
    [folders, items] = await Promise.all([
      api(`/api/libraries/${state.currentLibrary}/folders${folderQS}`),
      api(`/api/items?${params}`),
    ]);
  } else if (state.currentFolderDrilldown) {
    // Subfolder mit aktiviertem Drilldown: zeige seine direkten Unterordner + Items direkt in diesem Ordner
    const dpath = state.currentFolder;
    const ddMatchQS = (match ? `&match=${match}` : "") + ((lib && lib.imagesEnabled) ? "&images=1" : "");
    [folders, items] = await Promise.all([
      api(`/api/libraries/${state.currentLibrary}/folders?parent=${encodeURIComponent(dpath)}${ddMatchQS}`),
      (async () => {
        // Items direkt in currentFolder (nicht rekursiv durch Subfolder):
        // Dazu holen wir alle Items unter dem Pfad und filtern client-seitig auf direkte Children.
        const p2 = new URLSearchParams(params);
        p2.set("folder", dpath);
        const all = await apiGetCached(`/api/items?${p2}`);
        const prefix = dpath + "/";
        return all.filter(it => {
          if (!it.relPath.startsWith(prefix)) return false;
          const rest = it.relPath.substring(prefix.length);
          return rest.indexOf("/") === -1;
        });
      })(),
    ]);
  } else {
    // Standard: Subfolder ohne Drilldown → alle Items rekursiv flach
    params.set("folder", state.currentFolder);
    if (imagesLib) {
      // Bilder-Bibliotheken: Videos bleiben flach (Einstellung „Unterordner
      // anzeigen" gilt weiter, 1.6.21), aber Unterordner MIT Bildern bleiben als
      // Kachel erreichbar — Bilder gibt es nur ordnerweise, sonst wären sie hier
      // unsichtbar (Ursache des Mac/Linux-Unterschieds aus 1.6.20).
      const fp = `/api/libraries/${state.currentLibrary}/folders?parent=${encodeURIComponent(state.currentFolder)}&images=1${match ? `&match=${match}` : ""}`;
      let sub;
      [sub, items] = await Promise.all([api(fp), apiGetCached(`/api/items?${params}`)]);
      folders = (sub || []).filter(f => f.imageCount > 0);
    } else {
      items = await apiGetCached(`/api/items?${params}`);
    }
  }
  if (stale()) return;

  // Bilder (nur Bibliotheken mit "🖼 Bilder"): die Bilder, die direkt im
  // aktuellen Ordner liegen. Nicht bei Suche (die zeigt Videos).
  let images = [];
  if (lib && lib.imagesEnabled && !searching && !plFilter) {
    try {
      images = await api(`/api/libraries/${state.currentLibrary}/images?folder=${encodeURIComponent(state.currentFolder || "")}`);
    } catch (e) { images = []; }
    if (stale()) return;
  }
  // Suche in Bilder-Bibliotheken: zusätzlich Ordner, deren NAME passt (im
  // aktuellen Ordner samt Unterordnern) — einzelne Bilder werden nicht gesucht.
  if (imagesLib && searching) {
    try {
      folders = await api(`/api/libraries/${state.currentLibrary}/folder-search?folder=${encodeURIComponent(state.currentFolder || "")}&q=${encodeURIComponent($("#searchInput").value.trim())}`) || [];
    } catch (e) { folders = []; }
    if (stale()) return;
  }
  // Typ-Filter (nur Bilder-Bibliotheken): nur Bilder oder nur Videos anzeigen.
  if (imagesLib) {
    const typeF = $("#typeFilter") ? $("#typeFilter").value : "";
    if (typeF === "images") { items = []; folders = (folders || []).filter(f => f.imageCount > 0); }
    else if (typeF === "videos") { images = []; folders = (folders || []).filter(f => f.itemCount > 0); }
  }

  // Ab 3 Zeichen NICHT hier abbrechen: auch ohne Titeltreffer müssen die
  // Schauspieler- und Genre-Sektion laden (appendSearchResultCards unten zeigt
  // bei komplett leerem Ergebnis selbst „Keine Treffer"). Bug 2026-10-16:
  // „dakota" in Filme zeigte 0 Treffer, obwohl Dakota Johnson im Bestand ist.
  const searchSections = searching && searchQ.trim().length >= 3;
  if (folders.length === 0 && items.length === 0 && images.length === 0 && !searchSections) {
    if (filterActive) {
      // fuzzyExtraCount auch bei 0 exakten Treffern mitgeben — ein kurzer
      // Suchbegriff kann exakt leer sein, obwohl der Fuzzy-Modus etwas
      // fände (z.B. "star" exakt 0 Treffer, "star*" findet "Starship").
      renderBreadcrumb({ searchCount: 0, fuzzyExtraCount });
      const msg = searching
        ? `Keine Treffer für „${escapeHTML($("#searchInput").value.trim())}".`
        : `Keine Treffer mit den gewählten Filtern.`;
      grid.innerHTML = `<div class="empty">${msg}</div>`;
    } else {
      grid.innerHTML = `<div class="empty">Keine Einträge. Klicke „⟳ Scan" um die Bibliothek einzulesen.</div>`;
    }
    return;
  }

  // Bei aktiver Suche oder aktivem Filter: Breadcrumb mit Treffer-Anzahl aktualisieren
  if (filterActive) {
    // Bei Suche zählen wir nur items (keine Folders). Sonst items + folders.
    const count = searching ? items.length : items.length + folders.length;
    renderBreadcrumb({ searchCount: count, fuzzyExtraCount });
  }

  // Duplikate (mehrere Dateien mit gleicher TMDB-Metadata) zu einer Kachel mergen.
  // Der Varianten-Dropdown im Detail-Dialog lässt die Wahl zu, welche Datei
  // tatsächlich abgespielt/heruntergeladen wird.
  const merged = groupVariants(items);
  // Natürliche Title-Sortierung: Zahlen werden als Werte verglichen
  // (1, 2, …, 10, 11) statt lexikographisch (1, 10, 11, …, 2). Greift nur
  // wenn Sort = title; bei anderen Modi belassen wir die Server-Reihenfolge.
  applyNaturalTitleSort(merged);
  // Zufalls-Sort: Items + Folder client-seitig shuffeln. Frische Reihenfolge
  // bei jedem loadItems-Aufruf — nicht stabil über Reloads, aber das ist die
  // Definition von „zufällig".
  if ($("#sortSelect").value === "shuffle") {
    shuffleInPlace(merged);
    if (Array.isArray(folders)) shuffleInPlace(folders);
  }
  // Folder-Reihenfolge ebenfalls natürlich (Staffel 1, Staffel 2, …, Staffel 10)
  if (Array.isArray(folders) && folders.length > 1) {
    const folderCollator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
    folders.sort((a, b) => folderCollator.compare(folderDisplayTitle(a), folderDisplayTitle(b)));
  }
  // „Hinzugefügt"/„Dateigröße" in Bilder-Bibliotheken: auch Ordner und Bilder
  // der sichtbaren Ebene danach sortieren (Ordner: jüngster Inhalt).
  const rawSort = $("#sortSelect").value;
  if (imagesLib && rawSort === "imagecount") sortImagesLevel(folders, images, rawSort, effectiveSortDir());
  else if (imagesLib && !searching) sortImagesLevel(folders, images, sort, effectiveSortDir());
  // Bei searching=true überschreibt appendSearchResultCards() diese
  // Zuweisung weiter unten mit den tatsächlich gerenderten (pro Bibliothek
  // gruppierten) Kacheln — siehe Bugfix-Kommentar dort (Bulk-Auswahl fand
  // sonst weniger Items als sichtbare Checkboxen).
  state.lastRenderedItems = merged;
  state.lastRenderedFolders = folders || [];
  // playQueue: von musicPlayAlbum genutzt, wenn eine Musik-Kachel OHNE
  // expliziten queueIdx angeklickt wird (Fallback-Pfad in cards.js). Ohne
  // diese Zuweisung blieb hier die Queue vom zuletzt geöffneten Album stehen
  // — ein Klick auf einen Suchtreffer (dieser generische Pfad rendert Suche
  // UND normale Ordner-/Bibliotheksansichten) spielte dadurch fälschlich
  // Track 0 der ALTEN Queue statt des angeklickten Titels (User-Bericht
  // 2026-09-04). `searching` nutzt die rohen `items` (appendSearchResultCards
  // rendert daraus, nicht `merged`), alle anderen Zweige `merged`.
  state.playQueue = searching ? items : merged;

  // DocumentFragment: alle Kacheln im Speicher aufbauen und in einem einzigen
  // Reflow in den DOM hängen (statt einzeln appendChild → Layout-Trashing).
  const frag = document.createDocumentFragment();
  for (const f of folders) frag.appendChild(renderFolderCard(f, { showParent: searching }));
  if (searching) {
    // Such-Treffer: Episoden pro Serie zu einer Sammelkachel bündeln
    // (User-Wunsch, wie in der App). term/libraryId/folder aktivieren
    // zusätzlich die Schauspieler-Sektion ganz oben (User-Wunsch
    // 2026-09-20: auch innerhalb einer Filme-/Serien-Bibliothek, nicht nur
    // in der globalen Home-Suche).
    const shown = await appendSearchResultCards(frag, items, {
      term: searchQ,
      libraryId: state.currentLibrary,
      folder: state.currentFolder || "",
    });
    renderBreadcrumb({ searchCount: shown + folders.length, fuzzyExtraCount });
  } else {
    for (const it of merged) frag.appendChild(renderCard(it));
    images.forEach((im, i) => frag.appendChild(renderImageCard(im, i, images)));
  }
  grid.innerHTML = "";
  grid.appendChild(frag);
  if (imagesLib && !searching) showImageLevelSummary(folders, images);
  updateAlphaSidebar();
  // Season-Fallback-Info-Header voranstellen (s. Reset oben) — muss NACH dem
  // `grid.innerHTML = ""` passieren, sonst würde er sofort wieder gelöscht.
  if (state.pendingShowInfoHeader) {
    const info = state.pendingShowInfoHeader;
    const header = info.unmatched
      ? renderUnmatchedFolderHeader(info.folder)
      : renderShowHeader(info, null);
    grid.insertBefore(header, grid.firstChild);
  }
  // Fehlende Folgen je Kommissar (Tatort-Katalog, seit 1.4.65).
  if (!plFilter) applyCatalogGaps(grid, stale);
  }

}

// loadMoreFuzzySearchResults: Klick-Handler für den "🔍 N weitere Treffer"-
// Button (views.js renderBreadcrumb, appendFuzzyExtraButton). Lädt den
// Fuzzy-Modus (searchMode=fuzzy) derselben Suche nach und hängt NUR die
// zusätzlichen (im exakten Ergebnis noch nicht enthaltenen) Treffer ans Ende
// der bereits gerenderten Liste an — kein Neu-Rendern von vorn, kein
// visueller Sprung. state.fuzzySearchParams wird von renderDefaultLibraryGrid
// (grid.js) bei jeder Suche frisch gesetzt bzw. auf null zurückgesetzt.
async function loadMoreFuzzySearchResults() {
  if (!state.fuzzySearchParams) return;
  const p = new URLSearchParams(state.fuzzySearchParams);
  p.set("searchMode", "fuzzy");
  let extra;
  try {
    extra = await api(`/api/items?${p}`);
  } catch (e) {
    showToast(`Fehler: ${e.message}`, { kind: "error" });
    return;
  }
  // Dedup gegen die ROHEN exakten Treffer (inkl. der in Serien-Sammelkacheln
  // gebündelten Episoden) — state.lastRenderedItems enthält im Such-Modus
  // nur die "rest"-Items (siehe appendSearchResultCards), ein Dedup dagegen
  // hätte bereits gezeigte Serien-Episoden übersehen und eine zweite
  // Sammelkachel derselben Serie erzeugt.
  const known = new Set((state.lastSearchRawItems || []).map(it => it.id));
  const newItems = (extra || []).filter(it => !known.has(it.id));
  if (!newItems.length) return;
  const grid = $("#grid");
  const frag = document.createDocumentFragment();
  // Vorherige "rest"-Kacheln sichern — appendSearchResultCards() setzt
  // state.lastRenderedItems intern auf NUR die aus newItems gerenderten
  // "rest"-Items (siehe Kommentar dort), würde also die exakten Treffer
  // aus state.lastRenderedItems verdrängen statt sie zu ergänzen.
  const previousRendered = state.lastRenderedItems || [];
  await appendSearchResultCards(frag, newItems);
  grid.appendChild(frag);
  state.lastRenderedItems = previousRendered.concat(state.lastRenderedItems || []);
  state.lastSearchRawItems = (state.lastSearchRawItems || []).concat(newItems);
  state.playQueue = (state.playQueue || []).concat(newItems);
  // Erneutes Klicken soll nicht dieselben Treffer nochmal anhängen — der
  // Button wird von appendFuzzyExtraButton() nach dem Klick ohnehin entfernt,
  // dies ist nur die zugehörige Absicherung auf State-Ebene.
  state.fuzzySearchParams = null;
}

// Kachelgröße-Regler (User-Wunsch 2026-10-30): nur in Privat-Bibliotheken, dort
// skaliert er die Video-Kacheln. Filme-/Serien-Cover behalten ihre feste Größe.
// Wert pro Browser in localStorage; auf dem Handy (≤ 700 px) gelten weiter die
// festen Spalten aus dem Stylesheet.
function applyTileSize(kind, final) {
  const label = $("#tileSizeLabel");
  const slider = $("#tileSize");
  const grid = $("#grid");
  if (!label || !slider || !grid) return;
  const on = kind === "private";
  label.classList.toggle("hidden", !on);
  if (!on) { grid.style.removeProperty("--tile-min"); grid.dataset.tileApplied = ""; return; }
  // Beim Wechsel in eine Privat-Bibliothek zeigt das Grid noch die alten
  // (z. B. Film-)Kacheln — die Größe erst nach dem Rendern anwenden, sonst
  // blitzen die alten Poster kurz riesig auf.
  if (!final && grid.dataset.tileApplied !== "1") return;
  grid.dataset.tileApplied = "1";
  let px = 190;
  try { px = Number(localStorage.getItem("tileMin")) || 190; } catch {}
  slider.value = String(px);
  grid.style.setProperty("--tile-min", px + "px");
  if (!slider.dataset.bound) {
    slider.dataset.bound = "1";
    slider.addEventListener("input", () => {
      grid.style.setProperty("--tile-min", slider.value + "px");
      try { localStorage.setItem("tileMin", slider.value); } catch {}
    });
  }
}

// sortImagesLevel: Ordner und Bilder einer Ebene in Bilder-Bibliotheken nach
// dem gewählten Sortier-Modus ordnen. „added" = jüngster Inhalt (Ordner:
// addedAt = MAX aus Videos und Bildern, siehe mergeImageFolders), „size" nur
// für Bilder. Andere Modi lassen die Namens-Reihenfolge stehen.
function sortImagesLevel(folders, images, sort, dir) {
  const sign = dir === "asc" ? 1 : -1;
  const t = (v) => { const n = Date.parse(String(v || "").replace(" ", "T")); return isNaN(n) ? 0 : n; };
  if (sort === "added") {
    if (Array.isArray(folders)) folders.sort((a, b) => sign * (t(a.addedAt) - t(b.addedAt)));
    images.sort((a, b) => sign * (t(a.addedAt) - t(b.addedAt)));
  } else if (sort === "imagecount") {
    if (Array.isArray(folders)) folders.sort((a, b) => sign * ((a.imageCount || 0) - (b.imageCount || 0)));
  } else if (sort === "size") {
    images.sort((a, b) => sign * ((a.sizeBytes || 0) - (b.sizeBytes || 0)));
  }
}

// showImageLevelSummary: hängt an die Breadcrumb-Zählung an, wie viele Ordner
// mit Bildern und wie viele Bilder auf der sichtbaren Ebene liegen. Eigenes
// Span, weil loadCount() das #bc-count asynchron überschreibt.
function showImageLevelSummary(folders, images) {
  const bc = $("#breadcrumb");
  if (!bc) return;
  const old = bc.querySelector(".img-count");
  if (old) old.remove();
  const nFolders = (folders || []).filter(f => f.imageCount > 0).length;
  const nImages = (images || []).length;
  if (!nFolders && !nImages) return;
  const parts = [];
  if (nFolders) parts.push(`${nFolders.toLocaleString("de-DE")} Ordner mit Bildern`);
  if (nImages) parts.push(`${nImages.toLocaleString("de-DE")} Bild${nImages === 1 ? "" : "er"}`);
  const span = document.createElement("span");
  span.className = "count img-count";
  span.textContent = `🖼 ${parts.join(" · ")}`;
  const anchor = bc.querySelector("#bc-count");
  if (anchor) anchor.after(span); else bc.appendChild(span);
}
