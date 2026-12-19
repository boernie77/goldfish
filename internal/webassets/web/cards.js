// cards.js — alle Card-Render-Funktionen + zugehoerige Helper.
//
// Reihenfolge in index.html:
//   helpers → dialogs → api → cast → player-components → cards → app
//
// Public Functions (alle im window-Scope):
//   renderPlaylistCard, renderMissingPartCard, renderPersonShowCard,
//   renderCollectionCard, renderFolderCard, renderCard,
//   openMissingMovieDialog, hidePartButton
//
// Plus interner Helper:
//   createMissingMovieDialog (DOM-Setup fuer Missing-Part-Dialog)
//
// Diese Funktionen referenzieren globale Funktionen aus app.js (loadItems,
// openDetail, openPersonView, toggleWatchedOnCard, toggleFavoriteOnCard,
// state, …) — kein Problem, da sie erst bei User-Interaktion aufgerufen
// werden. Zum Zeitpunkt des Aufrufs ist app.js voll geladen und state
// initialisiert.

// Release-Pack-Ordner ("Luther.S01.-.S05.COMPLETE.German.DL.1080p.BluRay.x264-Scene")
// als Serientitel unbrauchbar: bei Scene-Namen (Punkte statt Leerzeichen) alles ab
// Staffel-/Qualitäts-/Jahresmarker abschneiden. Normale Ordnernamen bleiben unverändert.
function cleanShowFolderName(name) {
  if (!name || /\s/.test(name) || (name.match(/\./g) || []).length < 2) return name;
  const work = name.replace(/[._]/g, " ");
  const m = work.match(/\s(S\d{1,2}|Staffel|Season|COMPLETE|German|GERMAN|\d{3,4}p|(?:19|20)\d{2})(?=\s|$)/);
  const cut = (m ? work.slice(0, m.index) : work).trim();
  return cut || name;
}

function isReleaseFolderName(name) {
  return /[Ss]\d{1,2}[Ee]\d{1,3}/.test(name) || (!/\s/.test(name) && (name.match(/\./g) || []).length >= 2);
}

function renderPlaylistCard(p) {
  const el = document.createElement("article");
  // card--poster = gleiches 2:3-Format wie Film-/Serien-Kacheln
  el.className = "card folder card--poster playlist-card";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  // Poster-Priorität: TMDB-Metadata → Item-Thumbnail → 📋-Fallback
  let thumbInner;
  if (p.posterMetadataId) {
    thumbInner = `<img class="thumb-img" loading="lazy" decoding="async" alt="" src="/api/poster/metadata/${p.posterMetadataId}">`;
  } else if (p.posterItemId) {
    thumbInner = `<img class="thumb-img" loading="lazy" decoding="async" alt="" src="/api/thumb/${p.posterItemId}">`;
  } else {
    thumbInner = `<div class="playlist-thumb-icon">${p.kind === "music" ? "🎵" : "📋"}</div>`;
  }
  const unit = p.kind === "music" ? "Titel" : `Video${p.itemCount === 1 ? "" : "s"}`;
  el.innerHTML = `
    <div class="thumb">
      ${thumbInner}
      <span class="folder-count">${p.itemCount} ${unit}</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(p.name)}">${p.kind === "music" ? "🎵" : "📋"} ${escapeHTML(p.name)}</div>
      <div class="card-meta"><span>${p.kind === "music" ? "Musik-Playlist" : "Playlist"}</span></div>
    </div>
  `;
  const open = () => {
    enterPlaylist(p.id);
    loadItems();
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
  return el;
}

// Collection-Part-Kachel: für owned Parts wird renderCard() mit dem inline
// gelieferten Item-Record aufgerufen → identische Optik wie in der Library
// (Watched-Toggle, Format/Res/Duration, Poster). Fehlende Filme bekommen eine
// gedimmte Kachel im gleichen 2:3-Format plus "Fehlt"-Badge.
function renderCollectionPartCard(p, collectionId) {
  const hideBtn = collectionId ? hidePartButton(collectionId, p) : null;
  if (p.owned && p.item) {
    const card = renderCard(p.item);
    card.classList.add("collection-part");
    if (p.hidden) card.classList.add("is-hidden-part");
    if (hideBtn) card.appendChild(hideBtn);
    return card;
  }
  const el = document.createElement("article");
  el.className = "card card--poster collection-part is-missing";
  if (p.hidden) el.classList.add("is-hidden-part");
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  const imgUrl = p.posterPath
    ? `https://image.tmdb.org/t/p/w342${p.posterPath}`
    : "/placeholder.svg";
  const year = (p.releaseDate || "").slice(0, 4);
  // Noch nicht erschienene Teile (kein Datum oder Datum in der Zukunft)
  // zeigen "Bald" statt "Fehlt" — sie zählen serverseitig auch nicht gegen
  // die "✓ komplett"-Markierung der Sammlung, siehe ListCollections.
  const isUnreleased = !p.releaseDate || p.releaseDate > new Date().toISOString().slice(0, 10);
  const badgeLabel = isUnreleased ? "Bald" : "Fehlt";
  const badgeTitle = isUnreleased ? "Noch nicht erschienen" : "Film nicht in der Bibliothek";
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${imgUrl}">
      <span class="missing-badge${isUnreleased ? " missing-badge--upcoming" : ""}" title="${badgeTitle}">${badgeLabel}</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(p.title)}">${escapeHTML(p.title)}</div>
      <div class="card-meta">
        ${year ? `<span>${year}</span>` : ""}
        <span style="color:#94a3b8">${badgeLabel}</span>
      </div>
    </div>
  `;
  // Klick öffnet den TMDB-Detail-Dialog — Beschreibung, Rating, Cast.
  const open = (ev) => {
    if (ev && ev.target && ev.target.closest(".part-hide-btn")) return;
    openMissingMovieDialog(p.tmdbMovieId, p.title);
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(e); });
  if (hideBtn) el.appendChild(hideBtn);
  return el;
}

// Öffnet einen Detail-Dialog für Filme, die NICHT in der Bibliothek sind.
// Holt Daten direkt aus TMDB via Server-Proxy und rendert Poster, Plot,
// Rating, Cast. Kein Play/Download, nur Info.
async function openMissingMovieDialog(tmdbId, fallbackTitle) {
  const dlg = $("#missingMovieDialog") || createMissingMovieDialog();
  const body = dlg.querySelector(".missing-body");
  body.innerHTML = `<div class="loading">Lade TMDB-Daten für „${escapeHTML(fallbackTitle || "Film")}" …</div>`;
  if (!dlg.open) dlg.showModal();
  try {
    const m = await api(`/api/tmdb/movie/${tmdbId}`);
    const poster = m.posterPath
      ? `https://image.tmdb.org/t/p/w500${m.posterPath}`
      : "/placeholder.svg";
    const yearStr = m.year ? String(m.year) : "";
    const rating = (m.rating || 0) > 0
      ? `<span class="detail-rating">★ ${m.rating.toFixed(1)}</span>`
      : "";
    const runtime = m.runtimeMin ? `${m.runtimeMin} min` : "";
    // Identisches Cast-Markup wie im normalen Detail-Dialog: Wrapper
     // `.cast-strip`, dann `.cast-heading` + `.cast-row` mit <button>-Cards.
    // So scrollt er horizontal und Klick öffnet den Person-Filter.
    const castHtml = (m.cast && m.cast.length)
      ? `<div class="cast-strip">
          <h3 class="cast-heading">Besetzung</h3>
          <div class="cast-row">
            ${m.cast.map(c => `
              <button type="button" class="cast-card" data-tmdb-id="${c.tmdbId}" data-name="${escapeHTML(c.name)}" title="Filme/Serien mit ${escapeHTML(c.name)}">
                <div class="cast-photo" style="background-image:url('${c.profilePath ? `https://image.tmdb.org/t/p/w185${c.profilePath}` : "/placeholder.svg"}')"></div>
                <div class="cast-name">${escapeHTML(c.name)}</div>
                <div class="cast-role">${escapeHTML(c.character || "")}</div>
              </button>
            `).join("")}
          </div>
        </div>`
      : "";
    body.innerHTML = `
      <div class="detail-wrap">
        <div class="detail-poster" style="background-image:url('${poster}')"></div>
        <div class="detail-body">
          <h2>${escapeHTML(m.title || fallbackTitle || "")} <span class="missing-tag">Fehlt in der Bibliothek</span></h2>
          <div class="sub">
            ${rating}
            ${yearStr ? `<span>${yearStr}</span>` : ""}
            ${runtime ? `<span>${runtime}</span>` : ""}
            ${m.imdbId ? `<a href="https://www.imdb.com/title/${m.imdbId}" target="_blank" rel="noopener">IMDb ↗</a>` : ""}
            <a href="https://www.themoviedb.org/movie/${m.tmdbId}" target="_blank" rel="noopener">TMDB ↗</a>
          </div>
          <p class="overview">${escapeHTML(m.overview || "Keine Beschreibung verfügbar.")}</p>
          ${castHtml}
        </div>
      </div>
    `;
    // Cast-Karten klickbar machen — öffnet Person-Filter über alle Libs,
    // damit der User prüft, ob er Filme mit diesen Schauspielern besitzt.
    body.querySelectorAll(".cast-card").forEach(btn => {
      btn.addEventListener("click", () => {
        const tmdbId = Number(btn.dataset.tmdbId);
        const name = btn.dataset.name;
        dlg.close();
        // openPersonView resettet Home/Collections/Playlist-Flags konsistent.
        openPersonView(tmdbId, name);
      });
    });
  } catch (e) {
    body.innerHTML = `<div class="empty">TMDB-Daten konnten nicht geladen werden: ${escapeHTML(e.message)}</div>`;
  }
}

function createMissingMovieDialog() {
  const dlg = document.createElement("dialog");
  dlg.id = "missingMovieDialog";
  // Gleiche Klassen wie der echte Detail-Dialog, damit Breite/Padding/Poster-
  // Layout identisch aussehen.
  dlg.className = "modal detail-modal";
  dlg.innerHTML = `
    <div class="missing-body"></div>
    <div class="row icon-row">
      <button type="button" class="icon-btn" data-close title="Schließen" aria-label="Schließen">✕</button>
    </div>
  `;
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg || e.target.hasAttribute("data-close")) dlg.close();
  });
  document.body.appendChild(dlg);
  return dlg;
}

// Erzeugt einen kleinen Button in der Kachel-Ecke, um diesen Part aus der
// Sammlung auszublenden bzw. wieder einzublenden.
function hidePartButton(collectionId, p) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "part-hide-btn";
  btn.textContent = p.hidden ? "↺" : "✕";
  btn.title = p.hidden ? "Wieder einblenden" : "Aus dieser Sammlung ausblenden";
  btn.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    try {
      if (p.hidden) {
        await api(`/api/collections/${collectionId}/parts/${p.tmdbMovieId}/hide`, { method: "DELETE" });
      } else {
        await api(`/api/collections/${collectionId}/parts/${p.tmdbMovieId}/hide`, { method: "POST" });
      }
      invalidateItemsCache();
      loadItems();
    } catch (e) { appAlert("Aktualisierung fehlgeschlagen: " + e.message); }
  });
  return btn;
}

// renderPersonShowCard: Sammelkachel pro Serie im Person-Filter-Modus.
// Zeigt das Show-Poster (von der Parent-Show-Metadata, sonst Fallback auf
// Episoden-Thumbnail) + Show-Name aus dem Folder-Namen + Anzahl gefundener
// Episoden. Klick navigiert NICHT zum vollen Serien-Ordner (bei vielen
// Folgen und nur wenigen Gastauftritten unübersichtlich, User-Anfrage
// 2026-08-18) — stattdessen bleibt der Person-Filter aktiv und zeigt nur
// die schon geladenen Episoden dieser Show mit dem Schauspieler
// (state.personFilterShow, kein zusätzlicher Server-Call nötig).
function renderPersonShowCard(show) {
  const el = document.createElement("article");
  el.className = "card folder card--poster";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  const poster = show.showParentId
    ? `/api/poster/metadata/${show.showParentId}`
    : (show.fallbackThumbId ? `/api/thumb/${show.fallbackThumbId}` : "/placeholder.svg");
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${poster}">
      <span class="folder-count">${show.count} Folge${show.count === 1 ? "" : "n"}</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(show.folder)}">${escapeHTML(show.folder)}</div>
      <div class="card-meta"><span>📺 Serie</span></div>
    </div>
  `;
  const open = () => {
    state.personFilterShow = { folder: show.folder, libraryId: show.libraryId, episodes: show.episodes };
    loadItems();
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
  return el;
}

// renderSearchShowCard: Sammelkachel pro Serie in Such-Ergebnissen. Klick
// öffnet den Serien-Ordner (wie der data-show-link-Klick auf einer
// Episoden-Kachel) — anders als renderPersonShowCard, die im Person-Filter
// bleibt.
function renderSearchShowCard(show) {
  const el = document.createElement("article");
  el.className = "card folder card--poster";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  const poster = show.showParentId
    ? `/api/poster/metadata/${show.showParentId}`
    : (show.fallbackThumbId ? `/api/thumb/${show.fallbackThumbId}` : "/placeholder.svg");
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${poster}">
      <span class="folder-count">${show.count} Treffer</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(show.folder)}">${escapeHTML(show.folder)}</div>
      <div class="card-meta"><span>📺 Serie</span></div>
    </div>
  `;
  const open = () => {
    state.homeView = false;
    state.collectionsView = false;
    state.currentCollection = null;
    state.playlistsView = false;
    state.personFilter = null;
    state.personFilterShow = null;
    state.currentLibrary = show.libraryId;
    state.currentFolder = show.folder;
    state.currentFolderDrilldown = false;
    const si = $("#searchInput"); if (si) si.value = "";
    const ls = $("#librarySelect"); if (ls) ls.value = "lib:" + show.libraryId;
    loadItems();
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
  return el;
}

// appendSearchResultCards hängt Such-Treffer ans Fragment: Episoden werden pro
// Serie (libraryId + erstes rel_path-Segment) zu EINER Sammelkachel
// zusammengefasst (User-Wunsch, wie in der App), alles andere (Filme,
// Privatvideos) bleibt eine normale Kachel. Die Treffer werden nach Bibliothek
// gruppiert und in der Reihenfolge der Library-Reiter ausgegeben (Reihenfolge
// von state.libraries), jede Gruppe mit einer Zwischenüberschrift.
// Rückgabe: sichtbare Kachel-Anzahl (ohne Überschriften).
// appendSearchResultCards: rendert die aufgegliederte Trefferanzeige
// (User-Wunsch 2026-09-20: "Als Erstes sollen Schauspieler kommen ... dann
// Filmtitel ... und als letztes Serientitel"). opts.term aktiviert zusätzlich
// eine Schauspieler-Sektion GANZ OBEN (GET /api/search/people, serverseitig
// bereits auf denselben Library/Folder-Scope und dieselbe ACL/FSK wie die
// Item-Suche beschränkt) — weggelassen bei "N weitere Treffer" (Fuzzy-
// Nachlade-Aufruf), da die Schauspieler-Sektion dort bereits einmal oben
// steht und nicht dupliziert werden soll. Movies/Private-Kacheln (b.rest)
// erscheinen danach, Serien-Sammelkacheln (b.shows) zuletzt — das ergibt
// sich bereits aus der bestehenden Bucket-Reihenfolge unten, unverändert
// seit vor dieser Änderung.
async function appendSearchResultCards(frag, items, opts) {
  let peopleShown = 0;
  const term = opts && opts.term ? opts.term.trim() : "";
  if (term.length >= 3) {
    let people = [];
    try {
      const p = new URLSearchParams({ q: term });
      if (opts.libraryId) p.set("libraryId", opts.libraryId);
      if (opts.folder) p.set("folder", opts.folder);
      people = await api(`/api/search/people?${p}`);
    } catch (e) {
      people = [];
    }
    if (people && people.length) {
      const h = document.createElement("div");
      h.className = "person-section-title";
      h.textContent = "🎭 Schauspieler · " + people.length;
      frag.appendChild(h);
      const row = document.createElement("div");
      row.className = "search-people-row";
      for (const person of people) row.appendChild(renderSearchPersonCard(person));
      frag.appendChild(row);
      peopleShown = people.length;
    }
  }
  // Pro Library ein Bucket: { rest: [...items], shows: Map<folder, showObj> }
  const buckets = new Map();
  const bucketFor = (libID) => {
    let b = buckets.get(libID);
    if (!b) { b = { rest: [], shows: new Map() }; buckets.set(libID, b); }
    return b;
  };
  for (const it of items || []) {
    const b = bucketFor(it.libraryId);
    const isEp = it.metadata && it.metadata.tmdbType === "episode";
    const rel = (it.relPath || "").split("/");
    if (isEp && rel.length > 1) {
      let s = b.shows.get(rel[0]);
      if (!s) {
        s = {
          libraryId: it.libraryId,
          folder: rel[0],
          showParentId: (it.metadata && it.metadata.parentId) || 0,
          fallbackThumbId: it.id,
          count: 0,
        };
        b.shows.set(rel[0], s);
      }
      s.count++;
    } else {
      b.rest.push(it);
    }
  }

  // Ausgabe-Reihenfolge der Libraries = Reiter-Reihenfolge; unbekannte
  // Library-IDs (sollte nicht vorkommen) hinten anhängen.
  const libOrder = (state.libraries || []).map(l => l.id);
  const orderedLibIDs = [
    ...libOrder.filter(id => buckets.has(id)),
    ...Array.from(buckets.keys()).filter(id => !libOrder.includes(id)),
  ];
  const libName = (id) => {
    const l = (state.libraries || []).find(x => x.id == id);
    return l ? l.name : "Weitere";
  };

  let total = 0;
  // Bug gefixt 2026-09-07 (User-Report: \ud83d\udd17 Zusammenf\u00fchren fand nach dem
  // Ausw\u00e4hlen "0 ausgew\u00e4hlt" trotz sichtbar angehakter Kacheln): beide
  // Aufrufer setzten state.lastRenderedItems VORHER aus einem einzigen,
  // library-\u00fcbergreifenden groupVariants(items)-Aufruf \u2014 diese Funktion hier
  // gruppiert aber PRO BIBLIOTHEK (siehe Kommentar oben). Hat eine
  // Zuordnung wie "A Complete Unknown" Dateien in ZWEI verschiedenen
  // Bibliotheken (z. B. Filme + Bluray), fasst der \u00e4u\u00dfere, library-agnostische
  // groupVariants()-Aufruf sie zu WENIGER Eintr\u00e4gen zusammen als hier
  // tats\u00e4chlich als eigene Kacheln gerendert werden \u2014 state.lastRenderedItems
  // enthielt dadurch weniger IDs als sichtbare Checkboxen, Bulk-Auswahl \u00fcber
  // mehrere Bibliotheken hinweg griff ins Leere. Diese Funktion ist jetzt die
  // alleinige Quelle f\u00fcr state.lastRenderedItems im Such-Modus \u2014 exakt die
  // Items, die tats\u00e4chlich als anklickbare Kachel landen.
  const renderedItems = [];
  const multiLib = orderedLibIDs.length > 1;
  for (const libID of orderedLibIDs) {
    const b = buckets.get(libID);
    const mergedRest = groupVariants(b.rest);
    const showList = Array.from(b.shows.values())
      .sort((a, c) => a.folder.localeCompare(c.folder, "de"));
    const n = mergedRest.length + showList.length;
    if (!n) continue;
    // Überschrift je Bibliothek mit Anzahl: bei mehreren Bibliotheken ODER
    // wenn oben die Schauspieler-Sektion steht (sonst hängen die Filme
    // unüberschrieben unter den Personen, User-Report 2026-10-15).
    if (multiLib || peopleShown) {
      const h = document.createElement("div");
      h.className = "person-section-title";
      h.textContent = libName(libID) + " \u00b7 " + n;
      frag.appendChild(h);
    }
    for (const m of mergedRest) { frag.appendChild(renderCard(m)); renderedItems.push(m); }
    for (const s of showList) frag.appendChild(renderSearchShowCard(s));
    total += n;
  }
  state.lastRenderedItems = renderedItems;
  // Genre-Sektion (User-Wunsch 2026-10-16): NACH den Titeltreffern, unter
  // eigener Überschrift alle Filme/Serien, deren TMDB-Genre mit dem Suchbegriff
  // beginnt. Titeltreffer werden nicht doppelt gezeigt. Nicht bei
  // "weitere Treffer" (kein opts.term) und nicht im rekursiven Aufruf.
  let genreShown = 0;
  if (term.length >= 3 && !opts.noGenre) {
    let gItems = [];
    try {
      const p = new URLSearchParams({ genreSearch: term, sort: "title", dir: "asc" });
      if (opts.libraryId) p.set("libraryId", opts.libraryId);
      if (opts.folder) p.set("folder", opts.folder);
      gItems = await api(`/api/items?${p}`);
    } catch (e) {
      gItems = [];
    }
    const seen = new Set((items || []).map(i => i.id));
    gItems = (gItems || []).filter(i => !seen.has(i.id));
    if (gItems.length) {
      const h = document.createElement("div");
      h.className = "person-section-title";
      h.textContent = "\ud83c\udff7 Genre \u00b7 " + gItems.length;
      frag.appendChild(h);
      const shownBefore = state.lastRenderedItems || [];
      genreShown = await appendSearchResultCards(frag, gItems, { noGenre: true });
      state.lastRenderedItems = shownBefore.concat(state.lastRenderedItems || []);
    }
  }
  // Bug (User-Report 2026-09-20): Suche nach "Kaley" (Schauspielerin Kaley
  // Cuoco, kein Filmtitel "Kaley") zeigte 0 Treffer — der Aufrufer brach vor
  // dieser Funktion ab, sobald items leer war, BEVOR die unabhängige
  // Personen-Sektion überhaupt geladen wurde (siehe grid.js). Jetzt läuft
  // diese Funktion immer; bleiben am Ende BEIDE Sektionen leer, zeigt sie
  // selbst die "Keine Treffer"-Meldung.
  if (!total && !peopleShown && !genreShown) {
    frag.appendChild(Object.assign(document.createElement("div"),
      { className: "empty", textContent: `Keine Treffer für „${opts && opts.term ? opts.term : ""}".` }));
  }
  return total + peopleShown + genreShown;
}

// renderSearchPersonCard: Schauspieler-Kachel in der aufgegliederten
// Trefferanzeige (User-Wunsch 2026-09-20, siehe appendSearchResultCards).
// Klick öffnet den bestehenden Person-Filter (openPersonView, player.js) —
// zeigt alle Filme/Serien mit dieser Person über alle sichtbaren Bibliotheken.
function renderSearchPersonCard(person) {
  const el = document.createElement("article");
  el.className = "card person-card";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  const photo = person.profilePath
    ? `https://image.tmdb.org/t/p/w185${person.profilePath}`
    : "/placeholder.svg";
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${photo}">
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(person.name)}">${escapeHTML(person.name)}</div>
      <div class="card-meta"><span>🎭 Schauspieler</span></div>
    </div>
  `;
  const open = () => openPersonView(person.tmdbId, person.name);
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
  return el;
}

// renderPersonHeader: Info-Block über den Schauspieler (Foto + Lebensdaten +
// Biografie mit „mehr"-Toggle). person: { tmdbId, name, biography, birthday,
// deathday, placeOfBirth, knownForDepartment }.
function renderPersonHeader(person) {
  const el = document.createElement("div");
  el.className = "person-header";
  const facts = [];
  if (person.knownForDepartment) {
    const dep = person.knownForDepartment === "Acting" ? "Schauspiel" : person.knownForDepartment;
    facts.push(dep);
  }
  const y = (d) => (d && d.length >= 4 ? d.slice(0, 4) : "");
  if (person.birthday) {
    facts.push(person.deathday
      ? `${y(person.birthday)}–${y(person.deathday)}`
      : `geb. ${fmtDate(person.birthday)}`);
  }
  if (person.placeOfBirth) facts.push(person.placeOfBirth);
  const bio = (person.biography || "").trim();
  const bioShort = bio.length > 320 ? bio.slice(0, 320).replace(/\s+\S*$/, "") + "…" : bio;
  el.innerHTML = `
    <div class="person-header-photo" style="background-image:url('/api/person/${person.tmdbId}/profile')"></div>
    <div class="person-header-body">
      <h2>${escapeHTML(person.name || "")}</h2>
      ${facts.length ? `<div class="person-header-facts">${facts.map(f => `<span>${escapeHTML(f)}</span>`).join("")}</div>` : ""}
      ${bio ? `<p class="person-header-bio">${escapeHTML(bioShort)}${
        bio.length > bioShort.length ? ` <button type="button" class="link-btn person-bio-more">mehr</button>` : ""
      }</p>` : ""}
    </div>`;
  if (bio.length > bioShort.length) {
    const p = el.querySelector(".person-header-bio");
    el.querySelector(".person-bio-more").addEventListener("click", () => {
      p.textContent = bio;
    });
  }
  return el;
}

// renderPersonFilmCard: ausgegraute Kachel für einen Filmografie-Eintrag, der
// NICHT in der Bibliothek ist. credit: { tmdbId, mediaType, title, year, character, posterPath }.
function renderPersonFilmCard(credit) {
  const el = document.createElement("article");
  el.className = "card card--poster person-film-missing";
  const img = credit.posterPath
    ? `https://image.tmdb.org/t/p/w342${credit.posterPath}`
    : "/placeholder.svg";
  el.innerHTML = `
    <div class="thumb" style="background-image:url('${img}')">
      <span class="missing-badge" title="Nicht in der Bibliothek">nicht vorhanden</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(credit.title)}">${escapeHTML(credit.title)}</div>
      <div class="card-meta">
        ${credit.year ? `<span>${credit.year}</span>` : ""}
        ${credit.mediaType === "tv" ? `<span>📺 Serie</span>` : ""}
        ${credit.character ? `<span class="person-film-role">als ${escapeHTML(credit.character)}</span>` : ""}
      </div>
    </div>`;
  return el;
}

function renderCollectionCard(c) {
  const el = document.createElement("article");
  el.className = "card folder card--poster";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  // Datensatz für Alphabet-Sidebar (Sprung-Ziel) und Suche
  el.dataset.itemId = `col-${c.id}`;
  // Poster-Priorität: Sammlung selbst → erster Film der Sammlung → Placeholder
  let imgUrl = "/placeholder.svg";
  if (c.posterPath) imgUrl = `/api/poster/collection/${c.id}`;
  else if (c.fallbackMetaId) imgUrl = `/api/poster/metadata/${c.fallbackMetaId}`;
  // „Komplett"-Marker: Sammlung gilt als vollständig, wenn wir alle (nicht
  // ausgeblendeten) ERSCHIENENEN TMDB-Parts besitzen. Filme, deren Release
  // noch in der Zukunft liegt, zählen NICHT als fehlend — sobald sie
  // erscheinen, wird die Sammlung automatisch wieder „unvollständig".
  // part_count=0 heißt, die Parts wurden noch nicht vom Server gefetcht
  // → dann keine Bewertung möglich.
  const unreleased = c.unreleasedCount || 0;
  const effectiveTotal = Math.max(0, (c.partCount || 0) - (c.hiddenCount || 0));
  const releasedTotal = Math.max(0, effectiveTotal - unreleased);
  const complete = (c.partCount || 0) > 0 && c.movieCount >= releasedTotal;
  const completeBadge = complete
    ? (unreleased > 0
        ? `<span class="collection-complete" title="Alle erschienenen Filme vorhanden — ${unreleased} noch nicht erschienen">✓ komplett</span>`
        : `<span class="collection-complete" title="Sammlung komplett">✓ komplett</span>`)
    : "";
  const isFolderCol = c.kind === "folder";
  const countLabel = isFolderCol
    ? `${c.movieCount} Datei${c.movieCount === 1 ? "" : "en"}`
    : c.partCount
    ? `${c.movieCount}/${effectiveTotal} Film${effectiveTotal === 1 ? "" : "e"}`
    : `${c.movieCount} Film${c.movieCount === 1 ? "" : "e"}`;
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${imgUrl}">
      <span class="folder-count">${countLabel}</span>
      ${completeBadge}
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(c.name)}">${escapeHTML(c.name)}</div>
      <div class="card-meta"><span>📚 Sammlung</span></div>
    </div>
  `;
  const open = () => {
    if (isFolderCol) {
      // Ordner-Sammlung (seit 1.4.57): Ordner in der Ordner-Ansicht öffnen,
      // auch wenn er unter „Serien" in der Staffel-Ansicht läuft (grid.js
      // folderViewForced). Gilt, solange man innerhalb dieses Ordners bleibt.
      state.collectionsView = false;
      state.currentCollection = null;
      state.homeView = false;
      state.currentLibrary = c.libraryId;
      state.currentFolder = c.folder;
      // „Unterordner einzeln anzeigen" des Ordners übernehmen (Tatort:
      // Kommissar-Ordner als Kacheln statt aller Folgen flach).
      state.currentFolderDrilldown = !!c.drilldown;
      state.currentSeason = null;
      state.forcedFolderView = { libraryId: c.libraryId, folder: c.folder };
      const ls = $("#librarySelect"); if (ls) ls.value = "lib:" + c.libraryId;
      loadItems();
      return;
    }
    state.currentCollection = { id: c.id, name: c.name };
    loadItems();
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
  return el;
}

// folderDisplayTitle gibt den Anzeigetitel einer Folder-Kachel zurück
// (TMDB-Metadata-Titel falls verknüpft, sonst letztes Pfadsegment).
// Wird auch von updateAlphaSidebar/jumpToLetter genutzt.
function folderDisplayTitle(f) {
  if (f && f.metadata && f.metadata.title) return f.metadata.title;
  const segs = ((f && f.name) || "").split("/");
  return segs[segs.length - 1] || (f && f.name) || "";
}

function renderFolderCard(f, opts = {}) {
  const el = document.createElement("article");
  // Poster-Format bei Movies/TV-Libs (Show-Poster), 16:9 bei Privat
  const activeLib = state.libraries.find(l => l.id == state.currentLibrary);
  const isPosterLib = activeLib && (activeLib.kind === "movies" || activeLib.kind === "tv");
  el.className = "card folder" + (isPosterLib ? " card--poster" : "") + (activeLib && activeLib.kind === "private" ? " card--portrait" : "");
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  // Damit die Alphabet-Sidebar zu Folder-Kacheln springen kann:
  if (f && f.name) el.dataset.folderName = f.name;
  if (f && state.selectedFolders.has(f.name)) el.classList.add("selected");

  // Nur letztes Pfadsegment anzeigen (z.B. "KanalX" statt "a/Siterips/KanalX")
  const segs = f.name.split("/");
  const shortName = segs[segs.length - 1];

  let imgUrl = "", title = shortName, meta = "Ordner";
  let rating = "";
  if (f.metadata && f.metadata.posterPath) {
    imgUrl = `/api/poster/metadata/${f.metadataId}?v=${encodeURIComponent(f.metadata.posterPath)}`;
    title = f.metadata.title || shortName;
    if (f.metadata.year) meta = `${f.metadata.year} · ${f.itemCount} Episoden`;
    else meta = `${f.itemCount} Episoden`;
    if (f.metadata.rating) {
      rating = `<span class="rating">★ ${f.metadata.rating.toFixed(1)}</span>`;
    }
  } else if (f.thumbItemId) {
    imgUrl = `/api/thumb/${f.thumbItemId}`;
  } else if (f.thumbImageId) {
    imgUrl = `/api/images/${f.thumbImageId}/thumb`;
    // Vorschau ist ein Bild (Ordner ohne Video-Vorschau): Hochformat-Kachel.
    el.classList.add("card--portrait");
  }
  // Zähltext: Videos und/oder Bilder (Bilder nur in Bibliotheken mit "🖼 Bilder").
  const countParts = [];
  if (f.itemCount > 0 || !f.imageCount) countParts.push(`${f.itemCount} Video${f.itemCount === 1 ? "" : "s"}`);
  if (f.imageCount > 0) countParts.push(`${f.imageCount} Bild${f.imageCount === 1 ? "" : "er"}`);
  const countText = countParts.join(" · ");
  // Suchtreffer können tief liegen: zeigen, in welchem Ordner.
  if (opts.showParent && segs.length > 1) meta = `in ${segs.slice(0, -1).join(" / ")}`;
  const imgTag = imgUrl
    ? `<img class="thumb-img" loading="lazy" decoding="async" alt="" src="${imgUrl}">`
    : "";

  const drilldownIcon = f.drilldown
    ? `<span class="drilldown-indicator" title="Unterordner werden angezeigt">▸</span>`
    : "";
  const adminGear = state.me && state.me.isAdmin
    ? `<button class="folder-gear" title="Unterordner als Ebene anzeigen">⚙</button>`
    : "";
  const aliasBtn = state.me && state.me.isAdmin
    ? `<button class="folder-alias" title="Ordner nur in der Anzeige verschieben (Dateien bleiben)">↪</button>`
    : "";
  // Zeigt an, wenn diese Kachel mehrere physische Ordner zusammenfasst, die auf
  // dieselbe TMDB-Show gematcht sind (Store.mergeFoldersBySameShow) — z. B. ein
  // verwaister Ordner mit nur NFO/Poster neben dem echten Serienordner.
  const mergedIcon = Array.isArray(f.mergedFolders) && f.mergedFolders.length
    ? `<span class="folder-merged" title="Zusammengeführt mit: ${escapeHTML(f.mergedFolders.join(", "))}">🔗</span>`
    : "";
  // Vom Auto-Scan ausgeschlossen (siehe "🚫 Ordner vom Auto-Scan
  // ausschließen…" im Auto-Scan-Dialog) — nur für Admins sichtbar, ist ein
  // reines Admin-Konzept. Manuelle Scans sind davon NICHT betroffen, daher
  // der erklärende Tooltip statt eines missverständlichen "wird nie gescannt".
  const excludedIcon = f.excluded && state.me && state.me.isAdmin
    ? `<span class="folder-excluded" title="Vom Auto-Scan ausgeschlossen (manueller Scan erfasst diesen Ordner trotzdem)">🚫</span>`
    : "";

  el.innerHTML = `
    <div class="thumb">
      <div class="card-select" data-select></div>
      ${imgTag}
      ${rating}
      ${drilldownIcon}
      ${mergedIcon}
      ${excludedIcon}
      ${adminGear}
      ${aliasBtn}
      <span class="folder-count">${countText}</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(title)}">${escapeHTML(title)}</div>
      <div class="card-meta"><span>${escapeHTML(meta)}</span></div>
    </div>
  `;

  const enter = (ev) => {
    // Auswahl-Modus: Ordner/Serie markieren statt öffnen (zum Verschieben).
    if (state.selectionMode && state.me && state.me.isAdmin) { toggleFolderSelection(f, el, ev); return; }
    state.currentFolder = f.name;
    state.currentFolderDrilldown = !!f.drilldown;
    loadItems();
  };
  el.addEventListener("click", (e) => {
    if (e.target.classList.contains("folder-gear") || e.target.classList.contains("folder-alias")) return; // Knöpfe separat
    // Klick auf die Checkbox schaltet den Auswahl-Modus ein und markiert den Ordner.
    if (e.target.closest("[data-select]") && state.me && state.me.isAdmin) {
      if (!state.selectionMode) setSelectionMode(true);
      toggleFolderSelection(f, el, e);
      return;
    }
    enter(e);
  });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") enter(e); });

  // Admin-Toggle für Drilldown via Gear-Icon
  const gearBtn = el.querySelector(".folder-gear");
  if (gearBtn) {
    gearBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const newState = !f.drilldown;
      try {
        await api(`/api/libraries/${state.currentLibrary}/folders/drilldown`, {
          method: "PUT",
          body: JSON.stringify({ folder: f.name, drilldown: newState }),
        });
        loadItems();
      } catch (err) { appAlert(err.message); }
    });
  }
  const aliasEl = el.querySelector(".folder-alias");
  if (aliasEl) {
    aliasEl.addEventListener("click", (e) => {
      e.stopPropagation();
      openMoveDialog({ mode: "alias", folder: f.name });
    });
  }
  return el;
}

function renderCard(it, opts = {}) {
  const el = document.createElement("article");
  if (opts.queueIdx !== undefined) el.dataset.queueIdx = opts.queueIdx;
  // Poster-Format (2:3) für Movies/TV-Libraries, Video-Thumbnail-Format (16:9) für Privat
  const itLib = state.libraries.find(l => l.id == it.libraryId);
  const isPosterLib = itLib && (itLib.kind === "movies" || itLib.kind === "tv");
  // Musik-Bibliotheken (seit 2026-09-04): quadratisches Album-Cover statt
  // 2:3-Poster oder 16:9-Thumbnail, siehe .card--square in style.css.
  const isMusicLib = itLib && itLib.kind === "music";
  // Private Bibliotheken (z. B. YouTube-Downloads): Hochformat statt 16:9 (seit 1.6.33).
  const isPrivateLib = itLib && itLib.kind === "private";
  el.className = "card" + (it.watched ? " watched" : "") + (isPosterLib ? " card--poster" : "") + (isMusicLib ? " card--square" : "") + (isPrivateLib ? " card--portrait" : "");
  el.tabIndex = 0;
  el.setAttribute("role", "button");

  // Poster bevorzugen, sonst Video-Thumbnail, sonst Placeholder
  let imgUrl;
  let title = it.title;
  // rawTitle: die unveränderte Server-Vorgabe (Dateiname ohne Endung, siehe
  // scanner.go) — dient unten als Erkennung, ob `title` NIRGENDS überschrieben
  // wurde (kein TMDB-Match, kein SxxExx-geparster Show-Name, kein Custom-
  // Match). Nur dann macht die zweite Zeile (card-filename) noch Sinn als
  // "zusätzliche" Info; sonst würde sie denselben Text ein zweites Mal zeigen.
  const rawTitle = it.title;
  let subtitle = "";
  let episodeCode = ""; // separat, damit wir fett+groß stylen können
  let episodeName = ""; // TMDB-Episodentitel (kommt als 2. Zeile)
  let isTatort = false; // Tatort-Kachel: Titel + Kommissare groß, Nr./Code klein
  let episodeGroup = ""; // Zwischenordner, z. B. Tatort-Kommissar (3. Zeile)

  // Episode-Handling IMMER wenn TMDB-Type=episode, unabhängig davon ob ein
  // Still-Bild (posterPath) vorhanden ist. Vorher haben Episoden ohne
  // posterPath (z. B. TMDB-Platzhalter wie „Folge 16") die Release-Group als
  // Titel gezeigt — das war der NCIS-Sydney-Bug.
  const isEpisode = it.metadata && it.metadata.tmdbType === "episode";
  if (isEpisode) {
    const rel = (it.relPath || "").split("/");
    const showName = rel.length > 1 ? cleanShowFolderName(rel[0]) : "";
    if (showName) title = showName;
    const sn = String(it.metadata.season || 0).padStart(2, "0");
    const ep = String(it.metadata.episode || 0).padStart(2, "0");
    episodeCode = `S${sn}E${ep}`;
    // Doppelfolgen (S07E23E24.mkv): der Parser speichert episode_end auf
    // dem Item. Im Code als "S07E23-24" anzeigen.
    if (it.episodeEnd && it.episodeEnd > (it.metadata.episode || 0)) {
      const ee = String(it.episodeEnd).padStart(2, "0");
      episodeCode = `S${sn}E${ep}-${ee}`;
    }
    // Tatort: fortlaufende Folgennummer steckt im Dateinamen
    // (`Tatort.S1972E0019.Finke.Strandgut.mp4`, ORF `E186a`) — vor dem Code zeigen.
    const tNr = /^tatort$/i.test(cleanShowFolderName(rel[0] || "")) &&
      (it.relPath || "").match(/\.S\d{4}E0*(\d+[a-z]?)\./i);
    if (tNr) { episodeCode = `Nr. ${tNr[1]} · ${episodeCode}`; isTatort = true; }
    episodeName = it.metadata.title || "";
    // Zwischenordner der Serie anzeigen, wenn er KEIN Staffel-Ordner ist —
    // beim Tatort der Kommissar (`Tatort/Batic und Leitmayr/…`). User-Wunsch
    // 2026-09-30, nach der TMDB-Zuordnung stand er nirgends mehr auf der
    // Kachel. Staffel-/Specials-Ordner normaler Serien bleiben unsichtbar.
    // Release-Unterordner ("Luther.S05E03E04.German.DL…", Scene-Pack) sind keine
    // Gruppen — sie tragen nur den Release-Namen.
    if (rel.length > 2 && !/^(staffel|season|serie|s)\s*\d+$|^specials?$|^extras?$/i.test(rel[1].trim())
        && !isReleaseFolderName(rel[1])) {
      episodeGroup = rel[1];
    }
  } else if (itLib && itLib.kind === "tv") {
    // Unmatched TV-Item (z. B. Hallmark-Special, das TMDB unter Season 0
    // hat): Show-Name aus rel_path[0], Episodencode aus dem Filename
    // parsen — sonst zeigt die Kachel den Release-Junk-Filename als Titel.
    const rel = (it.relPath || "").split("/");
    const showName = rel.length > 1 ? cleanShowFolderName(rel[0]) : "";
    const m = (it.title || "").match(/[Ss](\d{1,2})[Ee](\d{1,3})/);
    if (showName && m) {
      title = showName;
      episodeCode = `S${m[1].padStart(2, "0")}E${m[2].padStart(2, "0")}`;
      episodeName = "(ohne TMDB-Zuordnung)";
    }
  }

  if (opts.showPoster && isEpisode && it.metadata.parentId && it.metadata.showPosterPath) {
    // Startseite (alle drei Streifen, "Fortsetzen" seit 2026-09-29):
    // Serienposter statt Folgen-Still. Titel/Folgencode bleiben unten.
    imgUrl = `/api/poster/metadata/${it.metadata.parentId}?v=${encodeURIComponent(it.metadata.showPosterPath)}`;
  } else if (isMusicLib && it.musicAlbumId) {
    // Album-Cover statt Video-Thumbnail — Musik-Items haben nie ein eigenes
    // Thumbnail (Scanner überspringt makeThumbnail für kind=music), das
    // Cover gehört zum Album (siehe scanner.extractAlbumCovers).
    imgUrl = `/api/poster/album/${it.musicAlbumId}`;
    if (it.artist) subtitle = it.artist;
  } else if (it.metadata && it.metadata.posterPath) {
    // Cache-Busting via ?v=<posterPath>: die Poster-URL hängt nur an der metadataId, die
    // sich bei einem Re-Match NICHT ändert — obwohl die Datei dahinter (anderer TMDB-
    // posterPath) eine andere ist. Ohne den Query-Param kann der Browser (oder ein
    // Client-Cache) nach einer Neuzuordnung noch das alte Poster unter derselben URL
    // zeigen (User-Bericht 2026-08-19: "American Fighter" zeigte ein falsch zugeschnitten
    // wirkendes Poster, reproduzierbar sowohl hier als auch in der nativen Mac-App).
    imgUrl = `/api/poster/metadata/${it.metadataId}?v=${encodeURIComponent(it.metadata.posterPath)}`;
  } else {
    imgUrl = it.hasThumb ? `/api/thumb/${it.id}` : "/placeholder.svg";
  }
  // Titel-/Jahr-Override aus den Metadaten — UNABHÄNGIG davon, welcher der
  // obigen Bild-URL-Zweige gegriffen hat (kein Musik-Item, kein Episode-Fall,
  // der seinen eigenen Titel schon oben gesetzt hat).
  // 🔴 Bug (gefixt 2026-09-06, User-Report mit Screenshot: eine per Custom-
  // Metadaten zugeordnete Serien-Episode ohne TMDB-Poster zeigte weiterhin
  // den rohen Release-Dateinamen als Kachel-Titel): dieser Override saß
  // bisher NUR im posterPath-Zweig — ein Item MIT Metadaten, aber OHNE
  // Poster (Custom-Match ohne hochgeladenes Bild, TMDB-Eintrag ohne Poster)
  // behielt dadurch immer `it.title` (Dateiname). Betrifft nicht nur
  // Musik/TV, sondern jede Custom-Zuordnung ohne Poster-Upload (Privat-Libs,
  // unmatched Serien-Ordner mit manuell gesetztem Titel).
  if (!isMusicLib && !isEpisode && it.metadata && it.metadata.title) {
    title = it.metadata.title;
    if (it.metadata.year) subtitle = String(it.metadata.year);
  }
  // Private Libraries (YouTube-Channels, Urlaubsordner, etc.): Top-Zeile zeigt
  // den Kanal/Top-Folder (relPath[0]) — der Dateiname/Titel kommt unten in der
  // card-filename-Zeile (CSS macht ihn dort etwas dicker). Per-Lib via
  // Library-Manager-Checkbox abschaltbar (channelLabelOnTop=false).
  const channelTop = itLib && itLib.kind === "private" && itLib.channelLabelOnTop !== false;
  // User-Anfrage 2026-09-08: getrennt wählbarer Ein/Aus-Schalter für die
  // card-filename-Zeile bei Filmen bzw. Serien (Zahnrad-Menü → "Anzeige").
  // Private/Musik-Bibliotheken sind davon unberührt (dort ist die Zeile Teil
  // des eigentlichen Titel-Layouts, kein optionales Extra).
  // Dateigröße je Bibliotheksart ein-/ausblendbar (Menü „Anzeige", seit 1.4.62).
  const showSize = !itLib ? true
    : itLib.kind === "movies" ? state.showSizeMovies !== false
    : itLib.kind === "tv" ? state.showSizeTv !== false
    : itLib.kind === "private" ? state.showSizePrivate !== false
    : true;
  // Bitrate je Bibliotheksart (Menü „Anzeige", seit 1.6.23), Default aus.
  const showBitrate = !!itLib && (
    itLib.kind === "movies" ? state.showBitrateMovies === true
    : itLib.kind === "tv" ? state.showBitrateTv === true
    : itLib.kind === "private" ? state.showBitratePrivate === true
    : false);
  const bitrateLabel = showBitrate ? fmtBitrate(it) : "";
  const showFilenameLine = itLib && itLib.kind === "movies" ? state.showFilenameMovies
    : itLib && itLib.kind === "tv" ? state.showFilenameTv
    : true;
  if (channelTop && !isEpisode) {
    const rel = (it.relPath || "").split("/").filter(Boolean);
    if (rel.length > 1) {
      title = rel[0];
    }
  }
  // Erscheinungsdatum auf der Kachel: nur wenn der Admin es für DIESE
  // Library explizit aktiviert hat (Library-Manager → "📅 Datum", nur bei
  // kind=private waehlbar — User-Wunsch 2026-09-17: "bei privaten Videos,
  // vor allem bei YouTube, muss das Erscheinungsdatum mit auf der Kachel
  // stehen ... für jede Bibliothek im Menü ein oder ausblenden". Bei
  // movies/tv steht das Jahr bereits aus TMDB auf der Infokarte, dort ist
  // showReleaseDate serverseitig immer false).
  // Welches Datum (seit 1.6.24, Menü „Anzeige"): Aufnahme-/Erscheinungsdatum
  // aus den Datei-Tags (releasedAt) oder „Hinzugefügt am" (addedAt).
  const dateAdded = ((itLib && state.tileDateKinds && state.tileDateKinds[itLib.id]) || state.tileDateKind) === "added";
  const released = (itLib && itLib.showReleaseDate === true) ? fmtDate(dateAdded ? it.addedAt : it.releasedAt) : "";
  const releasedTitle = dateAdded ? "Hinzugefügt am" : "Aufnahme-/Erscheinungsdatum";
  const rating = it.metadata && it.metadata.rating
    ? `<span class="rating">★ ${it.metadata.rating.toFixed(1)}</span>` : "";
  // Click-baren Haken einblenden: dimmt sich bei ungesehen, leuchtet grün bei gesehen.
  const watched = `<button type="button" class="watched-toggle ${it.watched ? "is-on" : ""}" title="${it.watched ? "Als ungesehen markieren" : "Als gesehen markieren"}" data-toggle-watched aria-label="${it.watched ? "Gesehen" : "Ungesehen"}">✓</button>`;
  // Confirm-Button nur in den Filter-Modi „duplicates", „suspicious" und
  // „unconfirmed" — dort will der User häufig die Zuordnung bestätigen, ohne
  // jedes Item einzeln zu öffnen. In anderen Views wäre der Button Clutter.
  const sortVal = $("#sortSelect") ? $("#sortSelect").value : "";
  const showConfirm = (sortVal === "duplicates" || sortVal === "suspicious" || sortVal === "unconfirmed")
                      && it.metadataId > 0 && !it.metadataConfirmed;
  const confirmBtn = showConfirm
    ? `<button type="button" class="confirm-toggle" title="Zuordnung bestätigen" data-toggle-confirm aria-label="Zuordnung bestätigen">✅</button>`
    : "";
  // Klickbares Herz wie der Watched-Haken: gedimmt wenn kein Favorit, rot wenn
  // Favorit. Click togglet und schließt Card-Click (Detail öffnen) aus.
  const fav = `<button type="button" class="fav-toggle ${it.favorite ? "is-on" : ""}" title="${it.favorite ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen"}" data-toggle-fav aria-label="${it.favorite ? "Favorit" : "Kein Favorit"}">${it.favorite ? "♥" : "♡"}</button>`;
  // Musik-Items haben keinen anderen Weg zum Edit-Metadata-Dialog — ein Klick
  // auf die Kachel spielt sofort ab (musicPlayAlbum, s. u.), öffnet NIE
  // openDetail(), wo der ✎-Button im Detail-Dialog sonst sitzt (User-Bericht
  // 2026-09-06: "ich sehe bei der Musik keinen Button zum Bearbeiten der
  // Metadaten"). Eigener Kachel-Overlay-Button, admin-only, nur bei Musik.
  const editMeta = (isMusicLib && state.me && state.me.isAdmin)
    ? `<button type="button" class="edit-toggle" title="Metadaten bearbeiten" data-toggle-edit-meta aria-label="Metadaten bearbeiten">✎</button>`
    : "";
  // Löschen-Overlay direkt neben dem ✎-Button (User-Wunsch 2026-09-12:
  // "neben jeden Bearbeitungsbutton auch ein Löschbutton") — gleiche
  // Sichtbarkeitsregel wie editMeta (Musik, admin-only), eigene Position
  // laut CLAUDE.md-Kachel-Koordinatentabelle-Empfehlung ("top:66 right:6").
  const deleteMeta = (isMusicLib && state.me && state.me.isAdmin)
    ? `<button type="button" class="delete-toggle" title="Titel löschen" data-toggle-delete-track aria-label="Titel löschen">${ICON_TRASH_SVG}</button>`
    : "";
  // ✕ "Aus Als nächstes entfernen" (nur Startseiten-Streifen, User-Wunsch
  // 2026-09-28). Direkt unter dem Gesehen-Haken (top:36 left:6, User-Wunsch)
  // — dort sitzt sonst nur ✅ Bestätigen, das nur in den Duplikat-/Prüf-
  // Sortierungen erscheint, nie auf der Startseite.
  const nextUpHide = (opts.nextUpHide && isEpisode)
    ? `<button type="button" class="nextup-hide-toggle" title="Aus „Als nächstes“ entfernen" data-nextup-hide aria-label="Aus Als nächstes entfernen">✕</button>`
    : "";
  let tp = "";
  if (it.trickplayStatus === "done") {
    tp = `<span class="tp-badge" title="Trickplay vorhanden">${ICON_FILM_SVG}</span>`;
  } else if (it.trickplayStatus === "pending") {
    tp = `<span class="tp-badge tp-pending" title="Trickplay wird generiert…">⋯</span>`;
  } else if (it.trickplayStatus === "failed") {
    tp = `<span class="tp-badge tp-failed" title="Trickplay fehlgeschlagen">!</span>`;
  }
  // Auflösung ist bei Musik-Titeln bedeutungslos (kein Video-Stream) — Badge
  // unterdrücken, statt ein irreführendes "360p" o.ä. anzuzeigen.
  const res = isMusicLib ? "" : resLabel(it);
  // ×N-Badge: bevorzugt aus dem clientseitigen _variants-Array (wenn der Merge
  // schon im aktuellen Grid passiert ist), sonst aus dem serverseitigen
  // variantCount (zeigt Geschwister-Files in anderen Libraries an, die im
  // aktuellen Render gar nicht enthalten sind).
  const localVariants = (it._variants && it._variants.length > 1) ? it._variants.length : 0;
  const serverVariants = (typeof it.variantCount === "number" && it.variantCount > 1) ? it.variantCount : 0;
  const vcount = Math.max(localVariants, serverVariants);
  const variantBadge = vcount ? `<span class="variant-badge" title="${vcount} Varianten verfügbar">×${vcount}</span>` : "";
  // ⧉-Badge: nur im "Datei in anderem Ordner"-Filter gesetzt — gleichnamige,
  // ähnlich große Datei(en) an anderer Stelle derselben Library.
  const dupePaths = Array.isArray(it.dupeOtherPaths) ? it.dupeOtherPaths : [];
  const dupeBadge = dupePaths.length
    ? `<span class="dupe-badge" title="Auch vorhanden als:&#10;${escapeHTML(dupePaths.join("\n"))}">⧉${dupePaths.length > 1 ? " ×" + dupePaths.length : ""}</span>`
    : "";
  // Persönliche Sterne-Bewertung (Privat-Libs, user_item_state.rating 1..3).
  // Overlay oben rechts unter dem Rating-Slot (top:66 right:6 laut CLAUDE.md-
  // Koordinatentabelle). Nur wenn > 0.
  const userRating = (itLib && itLib.kind === "private" && (it.rating || 0) > 0)
    ? `<span class="user-rating-badge" title="${it.rating} Sterne">${"★".repeat(it.rating)}</span>`
    : "";
  const selected = state.selection.has(it.id);
  if (selected) el.classList.add("selected");
  el.dataset.itemId = String(it.id);
  // card-filename (unten in card-body): bei channelTop (Privat, YouTube-
  // Style) immer der Titel (Ordnername steht schon oben). SONST: wenn
  // title NIRGENDS überschrieben wurde (title === rawTitle — kein TMDB-
  // Match, kein SxxExx-geparster Show-Name, kein Custom-Match), würde
  // cardFileName(it) exakt denselben Text wie oben nochmal zeigen
  // (User-Report 2026-09-05, ursprünglich nur für Privat-Libs gefixt, dann
  // exakt dasselbe Muster bei unmatched TV-Items wie Tatort reported —
  // jetzt generisch über title===rawTitle statt nur itLib.kind==="private").
  // Dann stattdessen den Ordnerpfad zeigen, wenn vorhanden. Bei ECHT
  // unterschiedlichem title (TMDB-Titel, Show-Name aus SxxExx-Parsing,
  // Custom-Match) bleibt cardFileName(it) unten stehen — der Dateiname ist
  // dort die zusätzliche Info.
  el.innerHTML = `
    <div class="card-select" data-select>${selected ? "✓" : ""}</div>
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${imgUrl}">
      ${rating}
      ${watched}
      ${confirmBtn}
      ${fav}
      ${editMeta}
      ${deleteMeta}
      ${nextUpHide}
      ${tp}
      ${variantBadge}
      ${dupeBadge}
      ${userRating}
      ${playlistBadgeHTML(it.id)}
      <span class="badge">${(it.container || "").toUpperCase()}</span>
      ${res ? `<span class="res-badge">${res}</span>` : ""}
      <span class="duration">${fmtDuration(it.durationSec)}</span>
    </div>
    <div class="card-body">
      <div class="card-title ${episodeCode ? "is-show-link" : ""}" title="${escapeHTML(title)}" data-show-link="${episodeCode ? 1 : 0}">${escapeHTML(title)}</div>
      <div class="card-meta${isTatort ? " is-tatort" : ""}">
        ${episodeCode ? `<span class="episode-code">${episodeCode}</span>` : ""}
        ${episodeName ? `<span class="episode-name">${escapeHTML(episodeName)}</span>` :
          isMusicLib ? (it.trackNo ? `<span>Track ${it.trackNo}</span>` : "") :
          (subtitle ? `<span>${escapeHTML(subtitle)}</span>` : `<span>${it.width || "?"}×${it.height || "?"}</span>`)}
        ${showSize ? `<span>${fmtSize(it.sizeBytes)}</span>` : ""}
        ${bitrateLabel ? `<span class="card-bitrate" title="Bitrate">${bitrateLabel}</span>` : ""}
        ${it.metadataConfirmed ? `<span class="confirmed-tick" title="Zuordnung bestätigt">✓</span>` : ""}
        ${released && !subtitle && !episodeName ? `<span title="${releasedTitle}">${released}</span>` : ""}
      </div>
      ${episodeGroup ? `<div class="card-group${isTatort ? " is-tatort" : ""}" data-group-link="1" title="Alle Folgen: ${escapeHTML(episodeGroup)}">${escapeHTML(episodeGroup)}</div>` : ""}
      ${showFilenameLine ? `<div class="card-filename" title="${escapeHTML(it.relPath || it.path || "")}">${escapeHTML(channelTop ? (it.title || cardFileName(it)) : (title === rawTitle && cardFolderPath(it)) ? cardFolderPath(it) : cardFileName(it))}</div>` : ""}
      ${sortVal === "duplicates" ? `<div class="card-duppath" title="${escapeHTML(it.relPath || it.path || "")}">${escapeHTML(cardFolderPath(it))}</div>` : ""}
      ${dupePaths.length ? `<div class="card-duppath" title="${escapeHTML(dupePaths.join("\n"))}">↳ auch: ${(() => {
        const ownDir = (() => { const r = it.relPath || it.path || ""; const i = r.lastIndexOf("/"); return i > 0 ? r.slice(0, i) : ""; })();
        // Wenn ein Zwilling im GLEICHEN Ordner liegt (typisch bei "≈ Ähnliche
        // Dateinamen"), den Dateinamen zeigen statt des identischen Ordnerpfads.
        return escapeHTML(dupePaths.map(p => {
          const i = p.lastIndexOf("/");
          const dir = i > 0 ? p.slice(0, i) : "";
          return dir === ownDir ? p.slice(i + 1) : (dir || "(Wurzel)");
        }).join(" · "));
      })()}</div>` : ""}
    </div>
  `;
  el.addEventListener("click", (ev) => {
    // Im Auswahl-Modus: Click togglet Selektion statt Detail zu öffnen.
    // Shift-Klick waehlt stattdessen den ganzen Bereich seit dem letzten
    // normalen Klick aus (Reihenfolge: state.lastRenderedItems, also genau
    // die zeilenweise links-nach-rechts gerenderte Grid-Reihenfolge).
    if (state.selectionMode) {
      if (ev.shiftKey && state.selectionAnchorId != null) {
        ev.preventDefault();
        selectRange(state.selectionAnchorId, it.id);
      } else {
        toggleSelection(it);
      }
      return;
    }
    // Click auf die Checkbox togglet immer (auch außerhalb des Modus → aktiviert ihn)
    if (ev.target && ev.target.closest("[data-select]")) {
      if (!state.selectionMode) setSelectionMode(true);
      if (ev.shiftKey && state.selectionAnchorId != null) {
        ev.preventDefault();
        selectRange(state.selectionAnchorId, it.id);
      } else {
        toggleSelection(it);
      }
      return;
    }
    // Click auf den Watched-Haken: Status togglen, Detail NICHT öffnen.
    const tog = ev.target && ev.target.closest("[data-toggle-watched]");
    if (tog) {
      ev.stopPropagation();
      toggleWatchedOnCard(it, tog);
      return;
    }
    // Click auf den Favoriten-Herzen: Status togglen, Detail NICHT öffnen.
    const favTog = ev.target && ev.target.closest("[data-toggle-fav]");
    if (favTog) {
      ev.stopPropagation();
      toggleFavoriteOnCard(it, favTog);
      return;
    }
    // Click auf den ✎-Edit-Metadata-Button (nur Musik-Kacheln, admin-only):
    // Detail NICHT öffnen (gäbe es für Musik ohnehin nicht) und NICHT
    // abspielen — stattdessen direkt den Edit-Dialog öffnen.
    const editTog = ev.target && ev.target.closest("[data-toggle-edit-meta]");
    if (editTog) {
      ev.stopPropagation();
      state.currentItem = it;
      openEditMetaDialog();
      return;
    }
    // Click auf den 🗑-Löschen-Button (nur Musik-Kacheln, admin-only, seit
    // 2026-09-12): Titel inkl. Datei auf Disk endgültig löschen.
    const delTog = ev.target && ev.target.closest("[data-toggle-delete-track]");
    if (delTog) {
      ev.stopPropagation();
      deleteMusicTrack(it).then(ok => { if (ok) { invalidateItemsCache(); loadItems(); } });
      return;
    }
    // Click auf ✕ im "Als nächstes"-Streifen: Serie nur aus der Ansicht
    // entfernen (Gesehen-Status/Dateien bleiben), Kachel sofort ausblenden.
    const hideTog = ev.target && ev.target.closest("[data-nextup-hide]");
    if (hideTog) {
      ev.stopPropagation();
      hideTog.disabled = true;
      api(`/api/home/nextup/${it.id}/hide`, { method: "POST" }).then(() => {
        const section = el.closest(".home-section");
        el.remove();
        if (section && !section.querySelector(".card")) section.remove();
        showToast("Aus „Als nächstes“ entfernt", { kind: "success" });
      }).catch(err => {
        hideTog.disabled = false;
        appAlert("Fehler: " + err.message);
      });
      return;
    }
    // Click auf den ✅-Confirm-Button (nur im Duplikate/Suspicious-Modus
    // gerendert): Zuordnung bestätigen, Detail NICHT öffnen. Danach Kachel
    // grün blinken lassen und Grid neu laden (im Suspicious-Modus
    // verschwindet das Item aus der Liste, im Duplikate-Modus bleibt es
    // bestätigt sichtbar).
    const cf = ev.target && ev.target.closest("[data-toggle-confirm]");
    if (cf) {
      ev.stopPropagation();
      cf.disabled = true;
      cf.textContent = "⏳";
      api(`/api/items/${it.id}/confirm`, {
        method: "PUT",
        body: JSON.stringify({ confirmed: true }),
      }).then(() => {
        showToast("Zuordnung bestätigt", { kind: "success" });
        invalidateItemsCache();
        loadItems();
      }).catch(err => {
        cf.disabled = false;
        cf.textContent = "✅";
        appAlert("Fehler: " + err.message);
      });
      return;
    }
    // Click auf den Serien-Titel (nur wenn Episode): zum Serien-Ordner springen
    // Klick auf den Zwischenordner (Tatort: Kommissar, seit 1.4.63) öffnet
    // diesen Ordner mit allen Folgen — wie ein Klick auf einen Schauspieler.
    // Immer Ordner-Ansicht (forcedFolderView), sonst würde grid.js für den
    // Unterordner eine Staffel-Ansicht versuchen.
    const groupLink = ev.target && ev.target.closest('[data-group-link="1"]');
    if (groupLink) {
      ev.stopPropagation();
      const rel = (it.relPath || "").split("/");
      if (rel.length > 2) {
        const folder = rel[0] + "/" + rel[1];
        state.homeView = false;
        state.collectionsView = false;
        state.currentCollection = null;
        state.playlistsView = false;
        state.personFilter = null;
        state.personFilterShow = null;
        state.currentLibrary = it.libraryId;
        state.currentFolder = folder;
        state.currentFolderDrilldown = false;
        state.currentSeason = null;
        state.forcedFolderView = { libraryId: it.libraryId, folder };
        $("#librarySelect").value = "lib:" + it.libraryId;
        loadItems();
        return;
      }
    }
    const showLink = ev.target && ev.target.closest('[data-show-link="1"]');
    if (showLink) {
      ev.stopPropagation();
      const rel = (it.relPath || "").split("/");
      if (rel.length > 1) {
        state.homeView = false;
        state.collectionsView = false;
        state.currentCollection = null;
        state.playlistsView = false;
        state.personFilter = null;
  state.personFilterShow = null;
        state.currentLibrary = it.libraryId;
        state.currentFolder = rel[0];
        state.currentFolderDrilldown = false;
        $("#librarySelect").value = "lib:" + it.libraryId;
        loadItems();
        return;
      }
    }
    // Musik-Kacheln starten die Wiedergabe direkt im persistenten Mini-Player
    // statt den (Video-shaped) Detail-Dialog zu öffnen (User-Anfrage
    // 2026-09-04). Queue = die gerade gerenderte Track-Liste, damit ⏭/⏮ im
    // Mini-Player durchs Album/die Suchergebnisse weiterschaltet.
    if (isMusicLib && typeof musicPlayAlbum === "function") {
      const queue = (state.playQueue && state.playQueue.length) ? state.playQueue : [it];
      const idx = opts.queueIdx !== undefined ? opts.queueIdx : queue.indexOf(it);
      musicPlayAlbum(queue, idx >= 0 ? idx : 0);
      return;
    }
    openDetail(it);
  });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.click(); });
  return el;
}

