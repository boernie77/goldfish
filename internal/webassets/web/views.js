// views.js — Home-Startseite + Staffel-Ansicht-Render.
//
// Reihenfolge in index.html:
//   helpers → dialogs → api → cast → player-components → cards → views → grid → app
//
// Public Functions (alle global):
//   renderHomeView         — Startseite (Fortsetzen / Als nächstes / Zuletzt hinzugefügt)
//   renderRangeContinuationCard — schmaler Stub fuer Doppelfolgen-Slot
//   plus Staffel-Ansicht-Helfer (Show-Header, Season-Cards, „⚠ Episoden
//   neu zuordnen", „↻ TMDB neu laden", Trickplay-Poll innerhalb der Show)
//
// Referenziert renderCard (cards.js), state (app.js), api (api.js),
// loadItems (grid.js), openDetail/openMissingMovieDialog (cards.js bzw.
// app.js). Aufrufe finden zur Laufzeit nach Boot statt — Globals sind
// dann da.

// --- Startseite ---

// renderHomeView: rendert die Startseite als Stapel pro Library. Jede Lib
// bekommt bis zu drei horizontal scrollbare Streifen (Fortsetzen, Als
// nächstes, Zuletzt hinzugefügt). Leere Streifen werden weggelassen.
function renderHomeView(grid, data) {
  grid.innerHTML = "";
  document.body.classList.remove("has-alpha-sidebar");
  const bar = $("#alphaSidebar"); if (bar) bar.classList.add("hidden");

  const wrap = document.createElement("div");
  wrap.className = "home-view";
  // Kein Button hier auf der Startseite (2026-09-02 wieder entfernt, User
  // wollte ihn nicht) — "🏠 Startseite anpassen" ist ausschließlich über das
  // Zahnrad-Menü → "Mein Konto" erreichbar (app.js Drawer-Handler,
  // views.js openHomePrefsDialog).

  const sections = data.sections || [];

  // Globaler Streifen: ein Titel, eine flache Reihe Kacheln aus allen
  // Libraries. Items werden vor dem Render gemerged (groupVariants).
  // `cardOpts` wird an renderCard durchgereicht (nextUpHide: ✕-Knopf in
  // "Als nächstes", showPoster: Serienposter statt Folgenbild).
  const renderGlobalStrip = (parent, title, items, cardOpts = {}) => {
    if (!items || !items.length) return;
    const secEl = document.createElement("section");
    secEl.className = "home-section";
    const h = document.createElement("h3");
    h.className = "home-section-title";
    h.textContent = title;
    secEl.appendChild(h);
    const strip = document.createElement("div");
    strip.className = "home-strip";
    const merged = groupVariants(items);
    for (const it of merged) {
      const card = renderCard(it, cardOpts);
      card.classList.add("home-card");
      // Einheitliche Kachelgröße auf der Startseite (User-Wunsch 2026-09-29):
      // alles im 2:3-Posterformat, Bild immer kachelfüllend. Videos ohne
      // Poster (private Bibliotheken) bekommen vom Server ein eigenes, großes
      // Hochformat-Bild (?format=portrait, 400×600 aus dem Originalvideo) —
      // die erste Fassung (kleines 16:9-Bild vor unscharfer Kopie) sah laut
      // User „furchtbar" aus.
      if (!card.classList.contains("card--poster")) card.classList.add("home-card--fit");
      // Startseite hat ein eigenes 2:3-Format (home-card--fit) — nicht das 3:4 der Bibliotheken.
      card.classList.remove("card--portrait");
      // Jede Kachel, die nur das Vorschaubild hat (kein Poster), holt das
      // Hochformat-Bild — auch Folgen in Serien-Bibliotheken ohne eigene
      // Zuordnung (Tatort): für die liefert der Server dort das Cover des
      // Serien-Ordners (api/thumb.go folderShowPoster, seit 1.4.56).
      const img = card.querySelector(".thumb-img");
      if (img && img.getAttribute("src") === `/api/thumb/${it.id}`) {
        img.src = `/api/thumb/${it.id}?format=portrait`;
      }
      strip.appendChild(card);
    }
    secEl.appendChild(strip);
    parent.appendChild(secEl);
  };

  // Layout-Variante seit 2026-05-10: Library-uebergreifende „Fortsetzen"
  // und „Als naechstes"-Streifen ganz oben, dann pro Library „Zuletzt
  // hinzugefuegt" — in der Reihenfolge des Topbar-Dropdowns.
  // continue ist server-seitig nach last_played_at DESC sortiert pro Lib,
  // wir mergen + re-sortieren cross-library; nextUp analog nach
  // showLastActivity (User-Report 2026-09-20: "Auf dem Server hat sich die
  // Sortierung der Als nächstes nicht geändert" — vorher sortierte diese
  // Zeile nach addedAt der NÄCHSTEN Folge, nicht danach, wann der User
  // zuletzt in DIESER Serie geschaut hat; showLastActivity kommt vom
  // Server, siehe internal/store/home.go HomeNextUpForLibrary).
  const allContinue = [];
  const allNextUp = [];
  for (const sec of sections) {
    if (Array.isArray(sec.continue)) allContinue.push(...sec.continue);
    if (Array.isArray(sec.nextUp))   allNextUp.push(...sec.nextUp);
  }
  // Cross-library Sort: continue nach lastPlayedAt desc (faellt auf addedAt
  // zurueck), nextUp nach showLastActivity desc (faellt auf addedAt zurueck,
  // z.B. wenn der Server noch eine aeltere Version ohne dieses Feld ist).
  const tsKey = (it, prefer) => {
    const v = (it && it[prefer]) || (it && it.addedAt) || "";
    return v;
  };
  allContinue.sort((a, b) => tsKey(b, "lastPlayedAt").localeCompare(tsKey(a, "lastPlayedAt")));
  allNextUp.sort((a, b) => tsKey(b, "showLastActivity").localeCompare(tsKey(a, "showLastActivity")));

  // Cap: 24 / 24 — sonst werden die Streifen unuebersichtlich lang.
  // Sichtbarkeit pro User abschaltbar (seit 2026-09-02, "🏠 Startseite
  // anpassen"-Dialog) — Default an, wenn der Server (ältere Version) die
  // Flags noch nicht mitschickt.
  if (data.showContinue !== false) renderGlobalStrip(wrap, "▶ Fortsetzen", allContinue.slice(0, 24), { showPoster: true });
  if (data.showNextUp !== false) renderGlobalStrip(wrap, "📺 Als nächstes", allNextUp.slice(0, 24), { nextUpHide: true, showPoster: true });

  // Pro Library: nur „Zuletzt hinzugefuegt", in Library-Reihenfolge.
  const flatAll = [...allContinue, ...allNextUp];
  for (const sec of sections) {
    if (!sec.recent || !sec.recent.length) continue;
    const lib = sec.library || {};
    const libBlock = document.createElement("div");
    libBlock.className = "home-lib-block";
    const h2 = document.createElement("h2");
    h2.className = "home-lib-title";
    h2.textContent = lib.name || "";
    h2.addEventListener("click", () => {
      state.homeView = false;
      state.currentLibrary = lib.id;
      state.currentFolder = null;
      $("#librarySelect").value = "lib:" + lib.id;
      loadItems();
    });
    libBlock.appendChild(h2);
    // Serien-Folgen zeigen hier das Serienposter statt eines Ausschnitts
    // aus der Folge (User-Wunsch 2026-09-28).
    renderGlobalStrip(libBlock, "🆕 Zuletzt hinzugefügt", sec.recent, { showPoster: true });
    wrap.appendChild(libBlock);
    flatAll.push(...sec.recent);
  }

  if (!sections.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Noch keine Inhalte. Lege eine Bibliothek an (📁 im Zahnrad-Menü) und scanne sie. "
      + "Im Menü kannst du festlegen, welche Bibliotheken hier erscheinen.";
    wrap.appendChild(empty);
  }
  grid.appendChild(wrap);
  state.lastRenderedItems = flatAll;
}

// buildLibPrefList: baut eine Checkbox+▲▼-Liste für EINE der beiden pro-User-
// Bibliotheks-Achsen (Reiterleiste ODER Startseite — bewusst getrennte
// Datenquellen/Endpoints, siehe openHomePrefsDialog-Kommentar). `libs` ist
// die vom Server bereits in effektiver Reihenfolge sortierte Liste.
// `opts`: { checkedKey, toggleUrl(libId), toggleBody(checked), orderUrl }.
// Rückgabe: true wenn min. eine Änderung geschrieben wurde (per Closure-Flag
// über `onDirty` gemeldet, da mehrere Sections denselben dirty-Zustand teilen
// können sollen).
function buildLibPrefList(container, libs, opts, onDirty) {
  const kindLabel = { movies: "Filme", tv: "Serien", private: "Privat" };

  async function persistOrder() {
    const ids = Array.from(container.querySelectorAll(".home-pref-row"))
      .map(row => Number(row.dataset.libId))
      .filter(id => id > 0);
    try {
      await api(opts.orderUrl, { method: "PUT", body: JSON.stringify({ ids }) });
      onDirty();
    } catch (e) { appAlert(e.message); }
    updateArrowState();
  }
  function updateArrowState() {
    const rows = Array.from(container.querySelectorAll(".home-pref-row"));
    rows.forEach((row, i) => {
      row.querySelector(".home-pref-up").disabled = i === 0;
      row.querySelector(".home-pref-down").disabled = i === rows.length - 1;
    });
  }

  for (const lib of libs) {
    const row = document.createElement("div");
    row.className = "home-pref-row";
    row.dataset.libId = String(lib.libraryId);

    const label = document.createElement("label");
    label.className = "lib-toggle home-pref-toggle";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = lib[opts.checkedKey] !== false;
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        await api(opts.toggleUrl(lib.libraryId), {
          method: "PUT",
          body: JSON.stringify(opts.toggleBody(box.checked)),
        });
        onDirty();
      } catch (e) {
        box.checked = !box.checked;
        appAlert(e.message);
      } finally {
        box.disabled = false;
      }
    });
    label.appendChild(box);
    label.appendChild(document.createTextNode(
      ` ${lib.name}${kindLabel[lib.kind] ? ` · ${kindLabel[lib.kind]}` : ""}`));
    row.appendChild(label);

    const arrows = document.createElement("span");
    arrows.className = "btn-group home-pref-arrows";
    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "icon-btn home-pref-up";
    upBtn.textContent = "▲";
    upBtn.title = "Nach oben verschieben";
    upBtn.addEventListener("click", () => {
      const prev = row.previousElementSibling;
      if (prev && prev.classList.contains("home-pref-row")) { container.insertBefore(row, prev); persistOrder(); }
    });
    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "icon-btn home-pref-down";
    downBtn.textContent = "▼";
    downBtn.title = "Nach unten verschieben";
    downBtn.addEventListener("click", () => {
      const next = row.nextElementSibling;
      if (next && next.classList.contains("home-pref-row")) { container.insertBefore(next, row); persistOrder(); }
    });
    arrows.appendChild(upBtn);
    arrows.appendChild(downBtn);
    row.appendChild(arrows);

    container.appendChild(row);
  }
  updateArrowState();
}

// openHomePrefsDialog: pro-Benutzer-Einstellungen für alles, was mit "was
// zeige ich mir selbst an" zu tun hat. DREI unabhängige Achsen (User-Wunsch
// 2026-09-02, nach anfänglich vereinheitlichtem Versuch explizit getrennt
// gefordert — eine Library kann z. B. aus der Reiterleiste ausgeblendet sein
// und trotzdem auf der Startseite erscheinen, oder umgekehrt):
//   1. Globale Streifen "▶ Fortsetzen"/"📺 Als nächstes" — PUT /api/home/strips
//   2. Bibliotheks-REITERLEISTE (Topbar) — GET/PUT /api/nav/preferences[/{id}],
//      PUT /api/nav/order (eigene Tabelle user_nav_prefs)
//   3. STARTSEITE (welche Libs + welche Reihenfolge dort) —
//      GET/PUT /api/home/preferences[/{id}], PUT /api/home/order (eigene
//      Tabelle user_home_prefs)
// Für jeden Benutzer verfügbar, kein Admin nötig. Beim Schließen wird —
// falls irgendetwas geändert wurde — die Reiterleiste (loadLibraries()) UND
// die Startseite (falls offen) neu geladen.
async function openHomePrefsDialog() {
  const dlg = $("#homePrefsDialog");
  const list = $("#homePrefsList");
  list.innerHTML = `<div class="hint">Lädt…</div>`;
  if (!dlg.open) dlg.showModal();
  let homeData, navData;
  try {
    [homeData, navData] = await Promise.all([
      api("/api/home/preferences"),
      api("/api/nav/preferences"),
    ]);
  } catch (e) {
    list.innerHTML = `<div class="hint">Fehler: ${escapeHTML(e.message)}</div>`;
    return;
  }
  let dirty = false;
  const markDirty = () => { dirty = true; };
  list.innerHTML = "";

  const addHeading = (text, first) => {
    const h = document.createElement("div");
    h.className = "drawer-section-label";
    h.style.margin = first ? "0 0 4px" : "16px 0 4px";
    h.textContent = text;
    list.appendChild(h);
    return h;
  };

  // 1) Globale Streifen
  addHeading("Globale Streifen", true);
  const stripDefs = [
    { key: "showContinue", text: "▶ Fortsetzen", body: v => ({ showContinue: v }) },
    { key: "showNextUp", text: "📺 Als nächstes", body: v => ({ showNextUp: v }) },
  ];
  for (const def of stripDefs) {
    const row = document.createElement("div");
    row.className = "home-pref-row";
    const label = document.createElement("label");
    label.className = "lib-toggle home-pref-toggle";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = homeData[def.key] !== false;
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        await api("/api/home/strips", { method: "PUT", body: JSON.stringify(def.body(box.checked)) });
        markDirty();
      } catch (e) {
        box.checked = !box.checked;
        appAlert(e.message);
      } finally {
        box.disabled = false;
      }
    });
    label.appendChild(box);
    label.appendChild(document.createTextNode(` ${def.text}`));
    row.appendChild(label);
    list.appendChild(row);
  }

  // Verweildauer (User-Wunsch 2026-09-28): wie lange ein Film/eine Folge in
  // "Fortsetzen" bzw. "Als nächstes" bleibt, gemessen am letzten Abspielen —
  // je Streifen getrennt. Pro Konto auf dem Server (PUT /api/home/strips),
  // gilt damit auch in den Apps. 0 = unbegrenzt.
  const maxAgeChoices = [[0, "unbegrenzt"], [7, "1 Woche"], [14, "2 Wochen"], [30, "1 Monat"],
    [60, "2 Monate"], [90, "3 Monate"], [180, "6 Monate"], [365, "1 Jahr"]];
  const maxAgeDefs = [
    { key: "continueMaxAgeDays", text: "⏳ Fortsetzen bleibt " },
    { key: "nextUpMaxAgeDays", text: "⏳ Als nächstes bleibt " },
  ];
  for (const def of maxAgeDefs) {
    const row = document.createElement("div");
    row.className = "home-pref-row";
    const label = document.createElement("label");
    label.className = "lib-toggle home-pref-toggle";
    label.textContent = def.text;
    const sel = document.createElement("select");
    for (const [days, text] of maxAgeChoices) {
      const opt = document.createElement("option");
      opt.value = String(days);
      opt.textContent = text;
      sel.appendChild(opt);
    }
    sel.value = String(homeData[def.key] || 0);
    let prev = sel.value;
    sel.addEventListener("change", async () => {
      sel.disabled = true;
      try {
        await api("/api/home/strips", { method: "PUT", body: JSON.stringify({ [def.key]: Number(sel.value) }) });
        prev = sel.value;
        markDirty();
      } catch (e) {
        sel.value = prev;
        appAlert(e.message);
      } finally {
        sel.disabled = false;
      }
    });
    label.appendChild(sel);
    row.appendChild(label);
    list.appendChild(row);
  }
  {
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = "Gerechnet ab dem letzten Abspielen. Ältere Einträge verschwinden nur aus der Ansicht.";
    list.appendChild(hint);
  }

  // 2) Wiedergabe — Pro-Konto-Schalter auf dem SERVER
  // (GET/PUT /api/playback/preferences), damit die Einstellung auch auf dem
  // nächsten Gerät gilt (User-Vorgabe 2026-09-18: "jede Nutzerin/jeder Nutzer
  // stellt es selbst ein (pro Konto gespeichert)"). Bewusst getrennt von den
  // localStorage-Schaltern in "Anzeige": dort geht es um diesen Browser, hier
  // um das Konto.
  addHeading("Wiedergabe");
  let pbData = { autoplayNext: false };
  try { pbData = await api("/api/playback/preferences"); } catch {}
  const playbackDefs = [
    {
      key: "autoplayNext",
      text: "⏭ Nächste Folge automatisch starten",
      hint: "Am Ende einer Serienfolge erscheint ein Hinweis mit Countdown " +
            "und Abbrechen-Knopf; die zuletzt eingestellte Auflösung gilt auch " +
            "für die dann folgende Folge.",
      body: v => ({ autoplayNext: v }),
    },
  ];
  for (const def of playbackDefs) {
    const row = document.createElement("div");
    row.className = "home-pref-row";
    const label = document.createElement("label");
    label.className = "lib-toggle home-pref-toggle";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !!pbData[def.key];
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        await api("/api/playback/preferences", { method: "PUT", body: JSON.stringify(def.body(box.checked)) });
        // Laufende Sitzung sofort mitziehen: player.js liest state.autoplayNext
        // erst am Ende einer Folge, ein Neustart ist also nicht nötig.
        state.autoplayNext = box.checked;
      } catch (e) {
        box.checked = !box.checked;
        appAlert(e.message);
      } finally {
        box.disabled = false;
      }
    });
    label.appendChild(box);
    label.appendChild(document.createTextNode(` ${def.text}`));
    row.appendChild(label);
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = def.hint;
    row.appendChild(hint);
    list.appendChild(row);
  }

  // 3) Reiterleiste
  const navLibs = navData.libraries || [];
  if (navLibs.length) {
    addHeading("Bibliotheks-Reiter oben");
    const navContainer = document.createElement("div");
    list.appendChild(navContainer);
    buildLibPrefList(navContainer, navLibs, {
      checkedKey: "onNav",
      toggleUrl: id => `/api/nav/preferences/${id}`,
      toggleBody: v => ({ onNav: v }),
      orderUrl: "/api/nav/order",
    }, markDirty);
  }

  // 4) Startseite
  const homeLibs = homeData.libraries || [];
  if (homeLibs.length) {
    addHeading("Startseite");
    const homeContainer = document.createElement("div");
    list.appendChild(homeContainer);
    buildLibPrefList(homeContainer, homeLibs, {
      checkedKey: "onHome",
      toggleUrl: id => `/api/home/preferences/${id}`,
      toggleBody: v => ({ onHome: v }),
      orderUrl: "/api/home/order",
    }, markDirty);
  }

  dlg.addEventListener("close", async () => {
    if (!dirty) return;
    // loadLibraries() holt state.libraries UND state.navPrefs neu und ruft
    // renderLibNav() selbst auf — deckt sowohl Reiterleiste- als auch reine
    // Startseiten-Änderungen ab (letztere brauchen davon nur loadItems()).
    await loadLibraries();
    if (state.homeView) loadItems();
  }, { once: true });
}

// User-Anfrage 2026-09-08: die bisherige Toolbar-Buttons "🔤 A-Z" (per-Ordner-
// Sichtbarkeits-Toggle der Buchstabenleiste) ist ins Zahnrad-Menü umgezogen,
// zusammen mit zwei neuen, getrennt wählbaren Schaltern für Dateinamen auf
// Film- bzw. Serien-Kacheln (state.showFilenameMovies/showFilenameTv,
// localStorage-basiert, siehe cards.js renderCard). Alle drei Werte gelten
// nur lokal für diesen Browser, kein Server-Roundtrip nötig — im Gegensatz zu
// openHomePrefsDialog() also ein reiner Sync von/zu localStorage.
// wireColorHexPair — verbindet einen <input type="color"> mit einem
// danebenliegenden Hex-Textfeld bidirektional: Picker ändern → Hexfeld
// aktualisiert sich; Hex eintippen/einfügen (nur bei gültigem 6-stelligem
// Code) → Picker + onApply() aktualisieren sich. Gemeinsamer Helfer für
// alle drei Glass-Farbwähler in openDisplayPrefsDialog(), siehe dort.
function wireColorHexPair(colorEl, hexEl, initialHex, onApply) {
  colorEl.value = initialHex;
  hexEl.value = (initialHex || "").toUpperCase();
  colorEl.oninput = () => {
    hexEl.value = colorEl.value.toUpperCase();
    onApply(colorEl.value);
  };
  const applyFromHex = () => {
    const v = hexEl.value.trim();
    const normalized = v.startsWith("#") ? v : `#${v}`;
    if (/^#[0-9a-fA-F]{6}$/.test(normalized)) {
      colorEl.value = normalized;
      hexEl.value = normalized.toUpperCase();
      onApply(normalized);
    } else {
      // Ungültige Eingabe: zurück auf den zuletzt gültigen Picker-Wert.
      hexEl.value = colorEl.value.toUpperCase();
    }
  };
  hexEl.addEventListener("change", applyFromHex);
  hexEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") applyFromHex();
  });
}

function openDisplayPrefsDialog() {
  const dlg = $("#displayPrefsDialog");
  const alphaBox = $("#displayPrefsAlphaSidebar");
  const moviesBox = $("#displayPrefsFilenameMovies");
  const tvBox = $("#displayPrefsFilenameTv");

  // Per-Ordner-Wert frisch lesen (kann sich seit dem letzten Öffnen des
  // Dialogs durch Navigation geändert haben) — kein Toggle, wenn außerhalb
  // einer Bibliothek geöffnet (z. B. Home/Sammlungen/Playlists).
  const toggleable = !!state.currentLibrary;
  alphaBox.disabled = !toggleable;
  alphaBox.checked = toggleable && !alphaSidebarHiddenHere();

  moviesBox.checked = state.showFilenameMovies;
  const plBox = $("#displayPrefsPlaylistBadge");
  plBox.checked = state.showPlaylistBadge;
  plBox.onchange = () => {
    state.showPlaylistBadge = plBox.checked;
    try { localStorage.setItem("showPlaylistBadge", plBox.checked ? "1" : "0"); } catch {}
    refreshPlaylistBadges();
  };
  tvBox.checked = state.showFilenameTv;

  renderDeleteWatchedButtonPrefs();
  renderDeleteProtectionPrefs();

  // Oberflächen-Stil (Glass) + Player-Steuerleiste (Pill) — siehe
  // applyUiSkin() in app.js und .video-js.player-skin-pill in style.css.
  const uiSkinSel = $("#displayPrefsUiSkin");
  const glassColorsBox = $("#displayPrefsGlassColors");
  const playerSkinSel = $("#displayPrefsPlayerSkin");

  uiSkinSel.value = state.uiSkin;
  playerSkinSel.value = state.playerSkin;
  glassColorsBox.classList.toggle("hidden", state.uiSkin !== "glass");

  uiSkinSel.onchange = () => {
    state.uiSkin = uiSkinSel.value;
    try { localStorage.setItem("uiSkin", state.uiSkin); } catch {}
    glassColorsBox.classList.toggle("hidden", state.uiSkin !== "glass");
    applyUiSkin();
  };
  // User-Wunsch 2026-09-08: "bei der Farbwahl soll bitte immer der aktuelle
  // Hexcode angezeigt werden, damit man diesen auch auf andere Geräte
  // übertragen kann" — jeder Color-Picker bekommt ein danebenliegendes
  // Textfeld, das den Hex-Wert live mitführt UND selbst editierbar ist
  // (Hex eintippen/einfügen aktualisiert den Picker + wendet ihn an).
  // wireColorHexPair() ist der gemeinsame Helfer für alle drei Paare.
  wireColorHexPair($("#displayPrefsGlassTint"), $("#displayPrefsGlassTintHex"), state.uiGlassTint, (hex) => {
    state.uiGlassTint = hex;
    try { localStorage.setItem("uiGlassTint", hex); } catch {}
    applyUiSkin();
  });
  wireColorHexPair($("#displayPrefsGridBg"), $("#displayPrefsGridBgHex"), state.uiGridBg, (hex) => {
    state.uiGridBg = hex;
    try { localStorage.setItem("uiGridBg", hex); } catch {}
    applyUiSkin();
  });
  wireColorHexPair($("#displayPrefsGlowColor"), $("#displayPrefsGlowColorHex"), state.uiGlowColor, (hex) => {
    state.uiGlowColor = hex;
    try { localStorage.setItem("uiGlowColor", hex); } catch {}
    applyUiSkin();
  });
  playerSkinSel.onchange = () => {
    state.playerSkin = playerSkinSel.value;
    try { localStorage.setItem("playerSkin", state.playerSkin); } catch {}
  };

  alphaBox.onchange = () => {
    const key = alphaSidebarStorageKey();
    if (!key) return;
    try {
      if (alphaBox.checked) localStorage.removeItem(key); // Default (an)
      else localStorage.setItem(key, "0");
    } catch {}
    updateAlphaSidebar();
  };
  moviesBox.onchange = () => {
    state.showFilenameMovies = moviesBox.checked;
    try { localStorage.setItem("showFilenameMovies", moviesBox.checked ? "1" : "0"); } catch {}
    loadItems();
  };
  tvBox.onchange = () => {
    state.showFilenameTv = tvBox.checked;
    try { localStorage.setItem("showFilenameTv", tvBox.checked ? "1" : "0"); } catch {}
    loadItems();
  };
  // Dateigröße je Bibliotheksart (seit 1.4.62) — gleiches Muster wie oben.
  // Bitrate (seit 1.6.23) läuft über dieselbe Schleife; Default dort AUS (=== true).
  for (const [id, key] of [["#displayPrefsSizeMovies", "showSizeMovies"], ["#displayPrefsSizeTv", "showSizeTv"], ["#displayPrefsSizePrivate", "showSizePrivate"],
    ["#displayPrefsBitrateMovies", "showBitrateMovies"], ["#displayPrefsBitrateTv", "showBitrateTv"], ["#displayPrefsBitratePrivate", "showBitratePrivate"]]) {
    const box = $(id);
    if (!box) continue;
    box.checked = key.startsWith("showBitrate") ? state[key] === true : state[key] !== false;
    box.onchange = () => {
      state[key] = box.checked;
      try { localStorage.setItem(key, box.checked ? "1" : "0"); } catch {}
      loadItems();
    };
  }

  // Datum auf Privat-Kacheln: Erscheinungs- oder Hinzugefügt-Datum (seit 1.6.24).
  const dateBox = $("#displayPrefsDateKinds");
  if (dateBox) {
    dateBox.innerHTML = "";
    const libs = (state.libraries || []).filter(l => l.kind === "private");
    for (const lib of libs) {
      const row = document.createElement("label");
      row.className = "switch-row";
      const span = document.createElement("span");
      span.textContent = "Datum auf Kacheln: " + lib.name + (lib.showReleaseDate ? "" : " (Datum aus)");
      const sel = document.createElement("select");
      for (const [v, t] of [["released", "Aufnahme-/Erscheinungsdatum"], ["added", "Hinzugefügt am"]]) {
        const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o);
      }
      sel.value = ((state.tileDateKinds || {})[lib.id] || state.tileDateKind) === "added" ? "added" : "released";
      sel.onchange = () => {
        state.tileDateKinds = Object.assign({}, state.tileDateKinds, { [lib.id]: sel.value });
        try { localStorage.setItem("tileDateKinds", JSON.stringify(state.tileDateKinds)); } catch {}
        loadItems();
      };
      row.append(span, sel);
      dateBox.appendChild(row);
    }
  }

  if (!dlg.open) dlg.showModal();
}

// --- Staffel-Ansicht für Serien ---

// renderSeasonFolders: in einem Serien-Ordner mit aktivem Staffel-Toggle
// werden die Staffeln als Kacheln angezeigt (wie Ordner). Klick öffnet
// die Folgen dieser Staffel.
function renderSeasonFolders(grid, data) {
  grid.innerHTML = "";
  document.body.classList.remove("has-alpha-sidebar");
  const bar = $("#alphaSidebar"); if (bar) bar.classList.add("hidden");

  // Show-Info-Header: Poster, Titel, Jahre, Genres, Rating, Beschreibung, Cast
  // counts: aus den geladenen Staffeln berechnen (owned + total falls TMDB sie liefert)
  const seasonsArr = data.seasons || [];
  const counts = {
    ownedSeasons: seasonsArr.length,
    ownedEpisodes: seasonsArr.reduce((s, x) => s + (x.ownedCount || 0), 0),
    totalSeasons: seasonsArr.length, // Fallback wenn TMDB-NumberOfSeasons nicht da
    totalEpisodes: seasonsArr.reduce((s, x) => s + (x.total || 0), 0),
  };
  if (data.show) grid.appendChild(renderShowHeader(data.show, counts));

  const seasons = data.seasons || [];
  if (!seasons.length) {
    const e = document.createElement("div");
    e.className = "empty";
    e.textContent = "Keine Staffel-Daten verfügbar. Möglicherweise ist die Serie noch nicht TMDB-zugeordnet oder der TMDB-Key fehlt.";
    grid.appendChild(e);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const sn of seasons) {
    const el = document.createElement("article");
    el.className = "card folder card--poster";
    el.tabIndex = 0;
    el.setAttribute("role", "button");
    const poster = sn.posterPath
      ? `https://image.tmdb.org/t/p/w342${sn.posterPath}`
      : "/placeholder.svg";
    // Owned-Episoden mit itemId aus dem Server-Response extrahieren — die
    // brauchen wir fuer den Bulk-Watched-Toggle. Duplikate via itemIds[].
    const ownedIds = [];
    for (const ep of (sn.episodes || [])) {
      if (ep.owned && ep.itemIds && ep.itemIds.length) {
        for (const id of ep.itemIds) {
          if (!ownedIds.includes(id)) ownedIds.push(id);
        }
      } else if (ep.owned && ep.itemId) {
        if (!ownedIds.includes(ep.itemId)) ownedIds.push(ep.itemId);
      }
    }
    const canMark = ownedIds.length > 0;
    // "Komplett gesehen" wenn alle owned Episoden watched sind. Server
    // liefert sn.watchedCount; wenn nicht vorhanden, fallback auf 0 →
    // Button bleibt grau bis Reload.
    const allWatched = canMark && (sn.watchedCount || 0) >= sn.ownedCount;
    const btnTitle = allWatched
      ? "Staffel ist komplett als gesehen markiert — klicken zum Aufheben"
      : "Ganze Staffel als gesehen markieren";
    const btnClass = allWatched ? "season-mark-watched is-on" : "season-mark-watched";
    el.innerHTML = `
      <div class="thumb">
        <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${poster}">
        <span class="folder-count">${sn.ownedCount}/${sn.total} Folgen</span>
        ${canMark ? `<button class="${btnClass}" title="${btnTitle}" data-ids="${ownedIds.join(",")}" data-all-watched="${allWatched ? "1" : "0"}">✓</button>` : ""}
      </div>
      <div class="card-body">
        <div class="card-title" title="${escapeHTML(sn.name || "")}">${escapeHTML(sn.name || ("Staffel " + sn.seasonNumber))}</div>
        <div class="card-meta"><span>Staffel ${sn.seasonNumber}</span></div>
      </div>
    `;
    el.addEventListener("click", () => {
      state.currentSeason = sn.seasonNumber;
      loadItems();
    });
    el.addEventListener("keydown", e => { if (e.key === "Enter") el.click(); });
    // Bulk-Mark-Watched: pro Staffel-Card. Hilft beim "schon eh die ganze
    // Serie gesehen, alle Episoden auf einmal als gesehen markieren".
    const markBtn = el.querySelector(".season-mark-watched");
    if (markBtn) {
      markBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const ids = ownedIds.slice();
        const seasonLabel = sn.name || ("Staffel " + sn.seasonNumber);
        // Toggle: wenn alle schon gesehen → als ungesehen markieren, sonst
        // als gesehen. Confirm fragt den passenden Text.
        const turningOff = allWatched;
        const targetWatched = !turningOff;
        const verb = turningOff ? "als UNgesehen" : "als gesehen";
        const ok = await appConfirm(`${ids.length} Folge${ids.length === 1 ? "" : "n"} der "${escapeHTML(seasonLabel)}" ${verb} markieren?`);
        if (!ok) return;
        markBtn.disabled = true;
        markBtn.textContent = "…";
        let okCnt = 0, failCnt = 0;
        for (const id of ids) {
          try {
            await api(`/api/items/${id}/watched`, {
              method: "PUT",
              body: JSON.stringify({ watched: targetWatched }),
            });
            okCnt++;
          } catch { failCnt++; }
        }
        if (failCnt === 0) showToast(`${okCnt} Folgen ${verb} markiert.`, { kind: "success" });
        else showToast(`${okCnt} markiert, ${failCnt} fehlgeschlagen.`, { kind: "error" });
        // Reload via Refresh der Staffel-View — markBtn re-rendert mit
        // aktuellen owned/watched-Counts (und gruener Farbe wenn alles).
        loadItems();
      });
    }
    frag.appendChild(el);
  }
  grid.appendChild(frag);
  state.lastRenderedItems = [];
}

// renderShowHeader: Info-Block über den Staffeln (Poster, Titel, Jahre,
// Genres, Rating, Beschreibung, horizontale Cast-Reihe — gleicher Stil
// wie der Detail-Dialog).
// Mapping für TMDB-Show-Status auf deutsche Labels.
const SHOW_STATUS_DE = {
  "Returning Series": "Laufend",
  "Ended": "Beendet",
  "Canceled": "Abgesetzt",
  "Cancelled": "Abgesetzt",
  "In Production": "In Produktion",
  "Planned": "Geplant",
  "Pilot": "Pilot",
};

function renderShowHeader(show, counts) {
  const el = document.createElement("section");
  el.className = "show-header detail-wrap";
  // Über den eigenen Poster-Proxy (nicht direkt TMDB-CDN) laden — der Proxy
  // liest den tatsächlich gespeicherten metadata.poster_path, der nach einem
  // eigenen Upload/Poster-Wechsel vom live-gefetchten TMDB-Wert abweicht
  // (synthetischer "custom:…"-Pfad, den TMDB-CDN nicht auflösen könnte).
  const poster = show.metadataId
    ? `/api/poster/metadata/${show.metadataId}`
    : (show.posterPath ? `https://image.tmdb.org/t/p/w342${show.posterPath}` : "/placeholder.svg");
  const y1 = (show.firstAirDate || "").slice(0, 4);
  const y2 = (show.lastAirDate || "").slice(0, 4);
  const yearRange = y1 && y2 && y1 !== y2 ? `${y1}–${y2}` : (y1 || y2 || "");
  const sub = [];
  if (yearRange) sub.push(yearRange);
  if (show.status) sub.push(escapeHTML(SHOW_STATUS_DE[show.status] || show.status));
  // Staffel-/Folgen-Anzahl: "3 Staffeln · 34 Folgen" (owned / total wenn beides bekannt)
  if (counts) {
    const totalS = show.numberOfSeasons || counts.totalSeasons || 0;
    const totalE = show.numberOfEpisodes || counts.totalEpisodes || 0;
    if (totalS > 0) {
      const s = counts.ownedSeasons != null && counts.ownedSeasons !== totalS
        ? `${counts.ownedSeasons}/${totalS} Staffeln` : `${totalS} Staffel${totalS === 1 ? "" : "n"}`;
      sub.push(escapeHTML(s));
    }
    if (totalE > 0) {
      const e = counts.ownedEpisodes != null && counts.ownedEpisodes !== totalE
        ? `${counts.ownedEpisodes}/${totalE} Folgen` : `${totalE} Folgen`;
      sub.push(escapeHTML(e));
    }
  }
  if (show.genres && show.genres.length) sub.push(escapeHTML(show.genres.join(" · ")));
  const rating = (show.rating || 0) > 0
    ? `<span class="detail-rating">★ ${show.rating.toFixed(1)}</span>` : "";
  const castHtml = (show.cast && show.cast.length)
    ? `<div class="cast-strip">
        <h3 class="cast-heading">Besetzung</h3>
        <div class="cast-row">
          ${show.cast.map(c => `
            <button type="button" class="cast-card" data-tmdb-id="${c.tmdbId}" data-name="${escapeHTML(c.name)}" title="Filme/Serien mit ${escapeHTML(c.name)}">
              <div class="cast-photo" style="background-image:url('${c.profilePath ? `https://image.tmdb.org/t/p/w185${c.profilePath}` : "/placeholder.svg"}')"></div>
              <div class="cast-name">${escapeHTML(c.name)}</div>
              <div class="cast-role">${escapeHTML(c.character || "")}</div>
            </button>`).join("")}
        </div>
      </div>`
    : "";
  el.innerHTML = `
    <div class="detail-poster" style="background-image:url('${poster}')"></div>
    <div class="detail-body">
      <h2>${escapeHTML(show.title || "")}</h2>
      <div class="sub">
        ${rating}
        ${sub.map(x => `<span>${x}</span>`).join("")}
      </div>
      ${show.overview ? `<p class="overview">${escapeHTML(show.overview)}</p>` : ""}
      <div class="show-actions" style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">
        ${show.showTmdbId ? `<button type="button" data-refresh-tmdb title="Lädt Show- und Staffel-Daten frisch von TMDB (Cache umgehen)">↻ TMDB neu laden</button>` : ""}
        <button type="button" data-edit-poster title="Anderes TMDB-Poster wählen oder eigenes Bild hochladen">🖼 Poster ändern</button>
        ${show.showTmdbId ? `<button type="button" data-reenrich-episodes title="Setzt ALLE Episoden-Zuordnungen dieses Ordners zurück und matcht neu (hilft bei Off-by-One-Fehlern)" style="background:#b45309;">⚠ Episoden neu zuordnen</button>` : ""}
        <button type="button" data-unmatch-folder title="Entfernt die Serien-Zuordnung komplett (kein automatisches Neu-Matchen — sonst würde ein Fehltreffer wie 'Terra Xpress' sofort wiederkehren). Danach normale Ordneransicht statt Staffel-Ansicht." style="background:#7f1d1d;">🚫 Zuordnung entfernen</button>
      </div>
      ${castHtml}
    </div>
  `;
  // "↻ TMDB neu laden": invalidiert serverseitig den Cache für diese Show
  // und fetcht die Staffel-Antwort frisch. Nützlich wenn TMDB Episoden-Titel
  // oder Stills aktualisiert hat, aber unser Cache noch die alten Daten hält.
  const refreshBtn = el.querySelector("[data-refresh-tmdb]");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "Lade frisch von TMDB…";
      const t0 = performance.now();
      try {
        const url = `/api/libraries/${state.currentLibrary}/seasons?folder=${encodeURIComponent(state.currentFolder)}&refresh=true`;
        const data = await api(url);
        const dur = Math.round(performance.now() - t0);
        const grid = $("#grid");
        grid.innerHTML = "";
        if (state.currentSeason == null) renderSeasonFolders(grid, data);
        else renderSeasonEpisodes(grid, data, state.currentSeason);
        // Kurzes Bestätigungs-Feedback am neu gerenderten Button (der alte
        // ist nach dem Re-Render weg). Sonst wirkt der Refresh unsichtbar,
        // wenn sich an den Daten nichts geändert hat.
        const newBtn = document.querySelector("[data-refresh-tmdb]");
        if (newBtn) {
          const original = newBtn.textContent;
          newBtn.textContent = `✓ Frisch geladen (${dur} ms)`;
          newBtn.style.background = "#16a34a";
          newBtn.style.color = "#fff";
          setTimeout(() => {
            newBtn.textContent = original;
            newBtn.style.background = "";
            newBtn.style.color = "";
          }, 2500);
        }
      } catch (err) {
        appAlert("TMDB-Refresh fehlgeschlagen: " + err.message);
        refreshBtn.disabled = false;
        refreshBtn.textContent = "↻ TMDB neu laden";
      }
    });
  }
  // "🖼 Poster ändern": öffnet denselben TMDB-Poster-Picker/Upload-Dialog wie
  // im Item-Detail-Dialog, aber gezielt auf die Show-metadata.id statt auf
  // state.currentItem — nach Anwenden wird die Show-Ansicht neu geladen statt
  // den (hier gar nicht offenen) Detail-Dialog zu aktualisieren.
  const editPosterBtn = el.querySelector("[data-edit-poster]");
  if (editPosterBtn) {
    editPosterBtn.addEventListener("click", () => {
      if (!show.metadataId) {
        appAlert("Für diese Serie wurde noch kein lokaler Metadaten-Eintrag gefunden — Poster kann erst nach einem TMDB-Match geändert werden.");
        return;
      }
      openPosterPicker(show.metadataId, async () => {
        const url = `/api/libraries/${state.currentLibrary}/seasons?folder=${encodeURIComponent(state.currentFolder)}`;
        const data = await api(url);
        const grid = $("#grid");
        grid.innerHTML = "";
        if (state.currentSeason == null) renderSeasonFolders(grid, data);
        else renderSeasonEpisodes(grid, data, state.currentSeason);
      });
    });
  }
  // „⚠ Episoden neu zuordnen": nukes alle Episoden-Matches im Ordner
  // (inkl. bestätigter!) und triggert den Enricher. Für Off-by-One-Probleme
  // wie Billions S2.
  const reenrichBtn = el.querySelector("[data-reenrich-episodes]");
  if (reenrichBtn) {
    reenrichBtn.addEventListener("click", async () => {
      const ok = await appConfirm("Alle Episoden-Zuordnungen dieser Serie zurücksetzen und neu matchen?\n\n" +
        "Auch bestätigte Zuordnungen werden verworfen. Die Show-Zuordnung selbst bleibt erhalten.");
      if (!ok) return;
      reenrichBtn.disabled = true;
      reenrichBtn.textContent = "Setze zurück…";
      try {
        const res = await api(`/api/libraries/${state.currentLibrary}/folders/re-enrich-episodes`, {
          method: "POST",
          body: JSON.stringify({ folder: state.currentFolder }),
        });
        reenrichBtn.textContent = `✓ ${res.unmatched || 0} Episoden zurückgesetzt, matche neu…`;
        reenrichBtn.style.background = "#16a34a";
        // 4s warten, dann Ansicht neu laden damit der Enricher Zeit hatte.
        setTimeout(async () => {
          const url = `/api/libraries/${state.currentLibrary}/seasons?folder=${encodeURIComponent(state.currentFolder)}&refresh=true`;
          const data = await api(url);
          const grid = $("#grid");
          grid.innerHTML = "";
          if (state.currentSeason == null) renderSeasonFolders(grid, data);
          else renderSeasonEpisodes(grid, data, state.currentSeason);
        }, 4000);
      } catch (err) {
        appAlert("Re-Match fehlgeschlagen: " + err.message);
        reenrichBtn.disabled = false;
        reenrichBtn.textContent = "⚠ Episoden neu zuordnen";
      }
    });
  }
  // "🚫 Zuordnung entfernen": setzt folder_metadata auf NULL + unmatched alle
  // Episoden dieses Ordners — Pendant zum Film/Episoden-"🚫 Zuordnung
  // entfernen" (setItemMetadata mit 0), das es für ganze Serien-Ordner bisher
  // nicht gab (User-Anfrage 2026-09-05, Terra-X-Fall: Ordner war fälschlich
  // auf "Terra Xpress" gematcht, "Serie zuordnen…" kann nur ERSETZEN, nie auf
  // "keine" zurück). Löst bewusst KEIN Re-Match aus — danach zeigt loadItems()
  // automatisch die normale Ordneransicht (Staffel-Ansicht-Fallback bei leeren
  // Seasons, siehe grid.js).
  const unmatchFolderBtn = el.querySelector("[data-unmatch-folder]");
  if (unmatchFolderBtn) {
    unmatchFolderBtn.addEventListener("click", async () => {
      const ok = await appConfirm(
        `Serien-Zuordnung für „${show.title || state.currentFolder}" komplett entfernen?\n\n` +
        "Alle Episoden dieses Ordners werden ebenfalls unmatched. Es wird NICHT automatisch neu " +
        "gematcht — der Ordner bleibt zugeordnungslos, bis du ihn manuell über „Serie zuordnen…" +
        "\" neu zuordnest.",
        { danger: true, okLabel: "Ja, entfernen" }
      );
      if (!ok) return;
      unmatchFolderBtn.disabled = true;
      unmatchFolderBtn.textContent = "Entferne…";
      try {
        await api(`/api/libraries/${state.currentLibrary}/folders/metadata`, {
          method: "DELETE",
          body: JSON.stringify({ folder: state.currentFolder }),
        });
        showToast("Serien-Zuordnung entfernt", { kind: "success" });
        loadItems();
      } catch (err) {
        appAlert("Entfernen fehlgeschlagen: " + err.message);
        unmatchFolderBtn.disabled = false;
        unmatchFolderBtn.textContent = "🚫 Zuordnung entfernen";
      }
    });
  }
  // Cast-Karten klickbar: öffnet Person-Filter quer über alle Libraries
  el.querySelectorAll(".cast-card").forEach(btn => {
    btn.addEventListener("click", () => {
      const tmdbId = Number(btn.dataset.tmdbId);
      const name = btn.dataset.name;
      // openPersonView setzt Home/Collections/Playlist konsistent zurück.
      openPersonView(tmdbId, name);
    });
  });
  return el;
}

// renderUnmatchedFolderHeader: schlanke Variante von renderShowHeader für
// Serien-Ordner OHNE jede TMDB-Zuordnung (showTmdbId===0) im Season-
// Fallback (User-Wunsch 2026-09-06: "bei nicht zugeordneten Serien soll auch
// so ein Infofenster aufgehen"). Anders als der volle Show-Header (der bei
// bereits zugeordneten, aber strukturell nicht passenden Ordnern wie
// Tatort/Terra-X unverändert mit den TMDB-Buttons weiterläuft, s. grid.js)
// gibt es hier nur "Serie zuordnen…" und "Poster hochladen" — die anderen
// TMDB-Buttons brauchen eine bestehende Zuordnung, die hier per Definition
// fehlt.
// "🖼 Poster hochladen" (User-Wunsch 2026-09-06: "ich will auch bei
// unzugeordneten Serien ein Poster hinzufügen können"): legt bei Klick
// zuerst per POST .../folders/metadata-manual einen Custom-Metadata-
// Eintrag an (Titel = Ordnername, kein TMDB-Match) und öffnet danach den
// normalen Poster-Picker/Upload-Dialog darauf — der TMDB-Tab bleibt dort
// leer (kein TMDB-Match), der Upload-Teil funktioniert unverändert generisch.
function renderUnmatchedFolderHeader(folder) {
  const el = document.createElement("section");
  el.className = "show-header detail-wrap";
  const title = folder.split("/").pop() || folder;
  el.innerHTML = `
    <div class="detail-poster" style="background-image:url('/placeholder.svg')"></div>
    <div class="detail-body">
      <h2>${escapeHTML(title)}</h2>
      <div class="sub"><span>Noch keine Serien-Zuordnung</span></div>
      <p class="overview">Für diesen Ordner wurde noch keine TMDB-Serie zugeordnet — deshalb gibt es
        weder eine Staffel-Übersicht noch Cast. Die Dateien darunter sind trotzdem normal nutzbar
        (Ordneransicht unten).</p>
      <div class="show-actions" style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" data-assign-folder>🔍 Serie zuordnen…</button>
        <button type="button" data-upload-poster>🖼 Poster hochladen</button>
      </div>
    </div>
  `;
  el.querySelector("[data-assign-folder]").addEventListener("click", () => {
    openMatchFolder(state.currentLibrary, folder);
  });
  el.querySelector("[data-upload-poster]").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const res = await api(`/api/libraries/${state.currentLibrary}/folders/metadata-manual`, {
        method: "POST",
        body: JSON.stringify({ folder }),
      });
      openPosterPicker(res.metadataId, () => loadItems());
    } catch (e) {
      appAlert("Fehler: " + e.message);
    } finally {
      btn.disabled = false;
    }
  });
  return el;
}

// renderSeasonEpisodes: nach Klick auf eine Staffel — normales Grid mit
// owned + missing Kacheln.
async function renderSeasonEpisodes(grid, data, seasonNum) {
  grid.innerHTML = "";
  document.body.classList.remove("has-alpha-sidebar");
  const bar = $("#alphaSidebar"); if (bar) bar.classList.add("hidden");

  // Show-Header auch hier — damit der TMDB-Refresh-Button verfügbar ist,
  // wenn man direkt in einer Staffel steckt. Counts beziehen sich auf die
  // aktuelle Staffel (owned/total der Folgen).
  const seasonData = (data.seasons || []).find(s => s.seasonNumber === seasonNum);
  if (data.show) {
    const counts = seasonData ? {
      ownedSeasons: 1,
      ownedEpisodes: seasonData.ownedCount || 0,
      totalSeasons: 1,
      totalEpisodes: seasonData.total || 0,
    } : null;
    grid.appendChild(renderShowHeader(data.show, counts));
  }

  const season = seasonData;
  if (!season) {
    const e = document.createElement("div");
    e.className = "empty";
    e.textContent = `Staffel ${seasonNum} nicht gefunden.`;
    grid.appendChild(e);
    return;
  }
  // Für owned-Kacheln brauchen wir die echten Item-Daten (damit renderCard die
  // normalen Badges + Klick-Verhalten hat). Wir fetchen die parallel — und
  // zwar ALLE Files pro Episode, falls mehrere Dateien dieselbe TMDB-Episode
  // mappen (typisch nach Auto-Rollover: S01E10-Release + S02E01-Release zeigen
  // beide auf dieselbe TMDB-Episode). Repräsentant pro Episode + _variants.
  const allIds = new Set();
  for (const e of (season.episodes || [])) {
    if (!e.owned) continue;
    const ids = (e.itemIds && e.itemIds.length) ? e.itemIds : (e.itemId ? [e.itemId] : []);
    ids.forEach(id => allIds.add(id));
  }
  const ownedItems = {};
  if (allIds.size) {
    const fetched = await Promise.all([...allIds].map(id => api(`/api/items/${id}`).catch(() => null)));
    for (const it of fetched) if (it) ownedItems[it.id] = it;
  }
  const frag = document.createDocumentFragment();
  const flatOwned = [];
  const seenPrimary = new Set();
  for (const ep of season.episodes || []) {
    let card;
    const epIds = (ep.itemIds && ep.itemIds.length) ? ep.itemIds : (ep.itemId ? [ep.itemId] : []);
    const epItems = epIds.map(id => ownedItems[id]).filter(Boolean);
    if (ep.owned && epItems.length) {
      // Repräsentant: höchste Auflösung, dann größte Bitrate (analog
      // groupVariants im Standard-Grid). Alle Geschwister-Files landen
      // unter `_variants` → das bestehende Variant-Dropdown im Detail-
      // Dialog greift automatisch und der „×N"-Badge erscheint.
      let rep = epItems[0];
      for (const cand of epItems) {
        if ((cand.height || 0) > (rep.height || 0) ||
            ((cand.height || 0) === (rep.height || 0) && (cand.bitrateKbps || 0) > (rep.bitrateKbps || 0))) {
          rep = cand;
        }
      }
      if (epItems.length > 1) {
        rep = { ...rep, _variants: epItems };
      }
      // Doppelfolge: der Slot für die erste Episode bekommt die normale
      // Kachel (renderCard zeigt "S07E23-24"). Die weiteren Slots der Range
      // werden als Continuation-Stub gerendert, öffnen aber dieselbe Datei.
      const primaryEpisode = rep.metadata && rep.metadata.episode;
      if (ep.episodeEnd && primaryEpisode && ep.episode !== primaryEpisode) {
        card = renderRangeContinuationCard(rep, ep);
      } else {
        card = renderCard(rep);
        if (!seenPrimary.has(rep.id)) {
          flatOwned.push(rep);
          seenPrimary.add(rep.id);
        }
      }
    } else {
      card = renderMissingEpisodeCard(ep);
    }
    frag.appendChild(card);
  }
  grid.appendChild(frag);
  state.lastRenderedItems = flatOwned;
}


// renderRangeContinuationCard zeigt einen Folgeplatz einer Doppelfolgen-Datei
// (z.B. S07E24, wenn die Datei S07E23E24.mkv heißt). Klick öffnet dasselbe
// Item wie der primäre Slot.
function renderRangeContinuationCard(it, ep) {
  const el = document.createElement("article");
  el.className = "card folder";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  el.dataset.itemId = String(it.id);
  const still = ep.stillPath
    ? `https://image.tmdb.org/t/p/w342${ep.stillPath}`
    : (it.hasThumb ? `/api/thumb/${it.id}` : "/placeholder.svg");
  const sxxexx = `S${String(ep.season).padStart(2,"0")}E${String(ep.episode).padStart(2,"0")}`;
  const rangeStart = it.metadata && it.metadata.episode || ep.episode;
  const rangeLabel = `S${String(ep.season).padStart(2,"0")}E${String(rangeStart).padStart(2,"0")}-${String(ep.episodeEnd).padStart(2,"0")}`;
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${still}">
      <span class="badge" title="Teil einer Doppelfolge">Teil von ${rangeLabel}</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(ep.title || "")}">${escapeHTML(ep.title || sxxexx)}</div>
      <div class="card-meta">
        <span class="episode-code">${sxxexx}</span>
        ${ep.airDate ? `<span>${escapeHTML(ep.airDate.slice(0,10))}</span>` : ""}
      </div>
    </div>
  `;
  el.addEventListener("click", () => openDetail(it));
  return el;
}


function renderMissingEpisodeCard(ep) {
  const el = document.createElement("article");
  el.className = "card collection-part is-missing";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  const still = ep.stillPath
    ? `https://image.tmdb.org/t/p/w342${ep.stillPath}`
    : "/placeholder.svg";
  const sxxexx = `S${String(ep.season).padStart(2,"0")}E${String(ep.episode).padStart(2,"0")}`;
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="${still}">
      <span class="missing-badge" title="Folge nicht in der Bibliothek">Fehlt</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(ep.title || "")}">${escapeHTML(ep.title || sxxexx)}</div>
      <div class="card-meta">
        <span class="episode-code">${sxxexx}</span>
        ${ep.airDate ? `<span>${escapeHTML(ep.airDate.slice(0,10))}</span>` : ""}
        <span style="color:#ef4444;font-weight:600">Fehlt</span>
      </div>
    </div>
  `;
  // Klick zeigt Episoden-Infos: wir nutzen einen leichten info-Dialog
  el.addEventListener("click", () => {
    appAlert(`${ep.title || sxxexx}\n${sxxexx}${ep.airDate ? " · " + ep.airDate : ""}\n\n${ep.overview || "Keine Beschreibung."}`);
  });
  return el;
}

async function loadCount(el, libId, folder) {
  try {
    const q = folder ? `?folder=${encodeURIComponent(folder)}` : "";
    const data = await api(`/api/libraries/${libId}/stats${q}`);
    const n = data.totalItems;
    const lib = state.libraries.find(l => l.id == libId);
    const isTV = lib && lib.kind === "tv";
    const isMusic = lib && lib.kind === "music";
    // Im TV-Library-Root: „N Folgen · M Serien". In Subfoldern (oder Movies/
    // Privat) bleibt das alte „N Videos"-Label. Musik-Bibliotheken zeigen
    // „N Titel" statt „Videos" (Tracks sind keine Videos).
    if (isTV && !folder && typeof data.folderCount === "number") {
      const showWord = data.folderCount === 1 ? "Serie" : "Serien";
      const epWord = n === 1 ? "Folge" : "Folgen";
      el.textContent = `(${n.toLocaleString("de-DE")} ${epWord} · ${data.folderCount.toLocaleString("de-DE")} ${showWord})`;
    } else if (isMusic) {
      // Album-Anzahl (User-Wunsch 2026-09-07) nur auf der Library-Root
      // dabei — libraryStats liefert albumCount nur wenn folder="" war.
      const albumSuffix = typeof data.albumCount === "number"
        ? ` · ${data.albumCount.toLocaleString("de-DE")} ${data.albumCount === 1 ? "Album" : "Alben"}`
        : "";
      el.textContent = `(${n.toLocaleString("de-DE")} Titel${albumSuffix})`;
    } else {
      el.textContent = `(${n.toLocaleString("de-DE")} Video${n === 1 ? "" : "s"})`;
    }
  } catch { el.textContent = ""; }
}

// Löscht in einer PRIVATEN Bibliothek (z. B. YouTube-Downloads) alle für den
// aktuellen User gesehenen Videos, behält aber pro Ordner immer das jeweils
// letzte GESEHENE Video (nicht das chronologisch letzte Video insgesamt —
// ein ungesehenes, neueres Video bleibt davon unabhängig ohnehin immer
// erhalten). Bewusst NUR für kind=private sichtbar, damit diese Aktion
// Serien/Filme nie treffen kann (User-Vorgabe).
function renderDeleteWatchedExceptLastButton(bc, lib, folder) {
  renderDeleteProtectionButton(bc, lib, folder);
  if (!lib || lib.kind !== "private" || !lib.deleteWatchedButtonEnabled) return;
  if (!state.me || !state.me.isAdmin) return;
  const btn = document.createElement("button");
  btn.className = "delete-watched-except-last-btn";
  btn.textContent = "🗑 Gesehene löschen (außer letzte)";
  btn.title = "Löscht alle gesehenen Videos in diesem Bereich, behält aber pro Ordner immer das letzte gesehene Video";
  btn.addEventListener("click", () => deleteWatchedExceptLast(lib.id, folder || ""));
  bc.appendChild(btn);
}

// Kleines Schloss im Breadcrumb, wenn für Bibliothek/Ordner Löschschutz aktiv
// ist (auch geerbt). Eingestellt wird er im Menü „Anzeige“ (Admin).
function renderDeleteProtectionButton(bc, lib, folder) {
  if (!lib || !state.me || !state.me.isAdmin) return;
  const lock = document.createElement("span");
  lock.className = "delete-protection-lock";
  lock.textContent = "🔒";
  lock.style.cssText = "font-size:13px; opacity:.8; margin-left:6px; display:none;";
  bc.appendChild(lock);
  const fq = folder ? `?folder=${encodeURIComponent(folder)}` : "";
  api(`/api/libraries/${lib.id}/delete-protection${fq}`).then(st => {
    if (!st.protected) return;
    lock.style.display = "";
    lock.title = st.own ? "Löschschutz aktiv"
      : `Löschschutz aktiv (über ${st.from ? `den Ordner „${st.from}"` : "die Bibliothek"})`;
  }).catch(() => lock.remove());
}

// Löschschutz im Menü „Anzeige“: je Bibliothek ein Schalter, dazu aufklappbar
// die Ordner der obersten Ebene (YouTube-Kanäle, Serien …). Admin-only,
// serverseitig durchgesetzt.
async function renderDeleteProtectionPrefs() {
  const section = $("#displayPrefsProtectSection");
  const list = $("#displayPrefsProtectLibs");
  if (!state.me || !state.me.isAdmin) { section.classList.add("hidden"); return; }
  section.classList.remove("hidden");
  list.innerHTML = "";
  let prot = {};
  try { prot = await api("/api/delete-protections"); } catch { /* leer */ }
  const mkRow = (label, checked, onChange) => {
    const row = document.createElement("label");
    row.className = "switch-row";
    const name = document.createElement("span");
    name.textContent = label;
    name.style.cssText = "overflow:hidden; text-overflow:ellipsis;";
    const sw = document.createElement("span");
    sw.className = "switch";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    const slider = document.createElement("span");
    slider.className = "slider";
    sw.append(input, slider);
    row.append(name, sw);
    input.addEventListener("change", async () => {
      const enabled = input.checked;
      input.disabled = true;
      try { await onChange(enabled); }
      catch (e) { input.checked = !enabled; appAlert(e.message); }
      finally { input.disabled = false; }
    });
    return row;
  };
  const put = (libId, folder, enabled) => api(`/api/libraries/${libId}/delete-protection`, {
    method: "PUT", body: JSON.stringify({ folder, enabled }),
  }).then(() => { if (state.currentLibrary == libId) renderBreadcrumb(); });

  for (const lib of (state.libraries || [])) {
    const set = new Set(prot[lib.id] || []);
    list.appendChild(mkRow(lib.name, set.has(""), (en) => put(lib.id, "", en)));
    const det = document.createElement("details");
    det.style.cssText = "margin:0 0 8px 14px;";
    const sum = document.createElement("summary");
    sum.textContent = "Ordner …";
    sum.style.cssText = "cursor:pointer; color:var(--text-dim); font-size:13px;";
    const box = document.createElement("div");
    det.append(sum, box);
    let loaded = false;
    det.addEventListener("toggle", async () => {
      if (!det.open || loaded) return;
      loaded = true;
      box.textContent = "Lade …";
      try {
        const all = await api(`/api/libraries/${lib.id}/all-folders`);
        const tops = new Set(all.filter(f => f && !f.includes("/")));
        for (const f of set) if (f) tops.add(f);
        box.innerHTML = "";
        if (!tops.size) { box.textContent = "Keine Ordner."; return; }
        for (const f of [...tops].sort((a, b) => a.localeCompare(b, "de"))) {
          box.appendChild(mkRow(f, set.has(f), (en) => put(lib.id, f, en)));
        }
      } catch (e) { box.textContent = e.message; loaded = false; }
    });
    list.appendChild(det);
  }
}

// Zeigt zuerst eine Vorschau der betroffenen Dateien (dryRun=1, löscht
// NICHTS), bevor überhaupt etwas gelöscht wird — seit 2026-09-16, nachdem
// ein Bug im Auswahl-Kriterium mehr Dateien traf als erwartet und die reine
// Anzahl im Protokoll keine Rückschlüsse mehr zuließ, welche Dateien konkret
// betroffen waren. Der User sieht jetzt die vollständige Liste, bevor er
// bestätigt.
async function deleteWatchedExceptLast(libId, folder) {
  let preview;
  try {
    const q = folder ? `?folder=${encodeURIComponent(folder)}&dryRun=1` : "?dryRun=1";
    preview = await api(`/api/libraries/${libId}/folders/delete-watched-except-last${q}`, { method: "POST" });
  } catch (e) {
    appAlert(e.message);
    return;
  }
  if (!preview.count) {
    appAlert("Nichts zu löschen — in diesem Bereich gibt es keine gesehenen Videos außer dem jeweils letzten pro Ordner.");
    return;
  }

  const scope = folder ? `Ordner „${folder}" (rekursiv)` : "der gesamten Bibliothek";
  const summary = $("#deleteWatchedPreviewSummary");
  summary.textContent = `${preview.count} Videos in ${scope} · ${fmtSize(preview.totalSizeBytes)} — werden UNWIDERRUFLICH gelöscht. Pro Ordner bleibt das jeweils letzte gesehene Video erhalten.`;

  const list = $("#deleteWatchedPreviewList");
  list.innerHTML = "";
  for (const it of preview.items) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex; justify-content:space-between; gap:12px; padding:4px 2px; border-bottom:1px solid var(--border); font-size:13px;";
    const name = document.createElement("span");
    name.textContent = it.relPath || it.title;
    name.style.cssText = "overflow:hidden; text-overflow:ellipsis; white-space:nowrap;";
    const size = document.createElement("span");
    size.style.cssText = "color:var(--text-dim); flex:0 0 auto;";
    size.textContent = fmtSize(it.sizeBytes);
    row.appendChild(name);
    row.appendChild(size);
    list.appendChild(row);
  }

  const dlg = $("#deleteWatchedPreviewDialog");
  const confirmBtn = $("#deleteWatchedPreviewConfirm");
  confirmBtn.textContent = `🗑 Diese ${preview.count} Dateien löschen`;
  confirmBtn.onclick = async () => {
    confirmBtn.disabled = true;
    try {
      const q = folder ? `?folder=${encodeURIComponent(folder)}` : "";
      const res = await api(`/api/libraries/${libId}/folders/delete-watched-except-last${q}`, { method: "POST" });
      dlg.close();
      showToast(
        `${res.deleted} gesehene Videos gelöscht` + (res.failed ? `, ${res.failed} fehlgeschlagen` : ""),
        { kind: res.failed ? "error" : "success" }
      );
      loadItems();
    } catch (e) {
      appAlert(e.message);
    } finally {
      confirmBtn.disabled = false;
    }
  };
  if (!dlg.open) dlg.showModal();
}

// Füllt die Admin-only-Bibliotheksliste im "🔤 Anzeige"-Dialog, über die der
// "🗑 Gesehene löschen (außer letzte)"-Button pro privater Bibliothek
// freigeschaltet wird. Wird bei jedem Öffnen des Dialogs neu aufgebaut
// (state.libraries kann sich seither geändert haben).
function renderDeleteWatchedButtonPrefs() {
  const section = $("#displayPrefsDeleteWatchedSection");
  const list = $("#displayPrefsDeleteWatchedLibs");
  if (!state.me || !state.me.isAdmin) {
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");
  list.innerHTML = "";
  const privateLibs = (state.libraries || []).filter(l => l.kind === "private");
  if (!privateLibs.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "Keine private Bibliothek vorhanden.";
    list.appendChild(p);
    return;
  }
  for (const lib of privateLibs) {
    const row = document.createElement("label");
    row.className = "switch-row";
    const name = document.createElement("span");
    name.textContent = lib.name;
    const sw = document.createElement("span");
    sw.className = "switch";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = !!lib.deleteWatchedButtonEnabled;
    const slider = document.createElement("span");
    slider.className = "slider";
    sw.appendChild(input);
    sw.appendChild(slider);
    row.appendChild(name);
    row.appendChild(sw);
    input.addEventListener("change", async () => {
      const enabled = input.checked;
      input.disabled = true;
      try {
        await api(`/api/libraries/${lib.id}/delete-watched-button`, {
          method: "PUT",
          body: JSON.stringify({ enabled }),
        });
        lib.deleteWatchedButtonEnabled = enabled;
        if (state.currentLibrary == lib.id) renderBreadcrumb();
      } catch (e) {
        input.checked = !enabled;
        appAlert(e.message);
      } finally {
        input.disabled = false;
      }
    });
    list.appendChild(row);
  }
}

// appendFuzzyExtraButton: "🔍 N weitere Treffer"-Button neben der
// Treffer-Anzahl in der Breadcrumb-Leiste. Wird nur angehängt, wenn der
// Server bei einer exakten FTS5-Suche zusätzliche Präfix-Treffer meldet
// (opts.fuzzyExtraCount, siehe grid.js renderDefaultLibraryGrid +
// internal/api/items.go listItems). Klick lädt die Erweiterung nach und
// hängt sie ans Ende der bereits gerenderten Liste an (grid.js
// loadMoreFuzzySearchResults) — kein Neu-Rendern von vorn, kein Sprung.
function appendFuzzyExtraButton(bc, opts) {
  if (!opts.fuzzyExtraCount) return;
  const btn = document.createElement("button");
  btn.className = "fuzzy-extra-btn";
  btn.type = "button";
  btn.title = "Zusätzliche Wortfragment-Treffer laden";
  btn.textContent = `🔍 ${opts.fuzzyExtraCount.toLocaleString("de-DE")} weitere Treffer`;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "🔍 Lädt …";
    try {
      await loadMoreFuzzySearchResults();
    } finally {
      btn.remove();
    }
  });
  bc.appendChild(btn);
}

function renderBreadcrumb(opts) {
  opts = opts || {};
  // Bei jedem Breadcrumb-Render auch die pinned Lib-Nav aktualisieren, damit
  // die aktive Auswahl (Hervorhebung) immer mit der echten Navigation matcht.
  renderLibNav();
  const bc = $("#breadcrumb");
  bc.innerHTML = "";

  if (state.currentPlaylist) {
    // Zurück-Button nur wenn wir in Playlist-Grid-Modus sind
    if (state.playlistsView) {
      const back = document.createElement("button");
      back.className = "back-btn";
      back.title = "Zurück zu allen Playlists";
      back.textContent = "←";
      back.addEventListener("click", () => {
        state.currentPlaylist = null;
        loadItems();
      });
      bc.appendChild(back);
    }
    const p = state.playlists.find(x => x.id == state.currentPlaylist);
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = "📋 " + (p ? p.name : "Playlist");
    bc.appendChild(cur);
    const count = document.createElement("span"); count.className = "count";
    if (p) count.textContent = `(${p.itemCount} Video${p.itemCount === 1 ? "" : "s"})`;
    bc.appendChild(count);
    // Close-Button rechts: restoriert den Nav-Kontext vor dem Playlist-Öffnen.
    // Nur anzeigen, wenn KEIN `←`-Pfeil schon da ist (also der User ist nicht
    // über die Playlist-Root reingekommen, sondern z.B. über das Dropdown
    // oder einen Direkt-Link). Sonst wäre ✕ + ← doppelt.
    if (state.playlistReturnNav && !state.playlistsView) {
      const close = document.createElement("button");
      close.className = "back-btn";
      close.style.marginLeft = "auto";
      close.title = "Playlist schließen — zurück zur vorherigen Ansicht";
      close.textContent = "✕";
      close.addEventListener("click", exitPlaylist);
      bc.appendChild(close);
    }
    return;
  }

  if (opts.playlistsRoot) {
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = "📋 Playlists";
    bc.appendChild(cur);
    const count = document.createElement("span"); count.className = "count";
    if (opts.searchCount !== undefined) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Playlists)`;
    }
    bc.appendChild(count);
    // Close-Button: zurück zur Nav-Position, von der aus der User die
    // Playlist-Übersicht geöffnet hat (z.B. Library-Grid oder Home).
    if (state.playlistReturnNav) {
      const close = document.createElement("button");
      close.className = "back-btn";
      close.style.marginLeft = "auto";
      close.title = "Playlists schließen — zurück zur vorherigen Ansicht";
      close.textContent = "✕";
      close.addEventListener("click", exitPlaylist);
      bc.appendChild(close);
    }
    return;
  }

  if (opts.homeRoot) {
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = "🏠 Startseite";
    bc.appendChild(cur);
    // Bugfix 2026-08-22 (User: "am Server wird auch nicht die Anzahl der Treffer
    // angezeigt"): der homeRoot-Zweig hier gab `opts.searchCount` (von grid.js bei der
    // library-übergreifenden Startseiten-Suche schon korrekt mitgeschickt) bisher nie
    // aus — anders als playlistsRoot/personFilter, die dasselbe Feld längst rendern.
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Treffer)`;
      bc.appendChild(count);
    }
    appendFuzzyExtraButton(bc, opts);
    return;
  }

  // musicAlbumView: geöffnetes Album einer Musik-Bibliothek — vorher hatte
  // der Album-Detail-Header (music.js renderAlbumTracks) einen eigenen
  // inline "←"-Button im .link-btn-Stil (blauer Unterstrich-Text), der
  // optisch nicht zum runden .back-btn passte, den JEDE andere Bibliothek
  // für "eine Ebene zurück" nutzt (User-Feedback 2026-09-12, mit
  // Screenshot des Serien-Beispiels). Jetzt derselbe Button/dieselbe
  // Stelle (#breadcrumb) wie überall sonst.
  if (opts.musicAlbumView) {
    const back = document.createElement("button");
    back.className = "back-btn";
    back.title = "Zurück zur Album-Übersicht";
    back.textContent = "←";
    back.addEventListener("click", () => {
      state.currentAlbum = null;
      // Restauriert einen beim Öffnen des Albums weggeräumten Suchbegriff
      // (openMusicAlbum leert das Feld bewusst, siehe dort) — sonst
      // verliert man einen Künstler-/Album-Filter beim Reingehen+Zurückgehen.
      const si = $("#searchInput");
      if (si && state.albumSearchStash) si.value = state.albumSearchStash;
      state.albumSearchStash = "";
      loadItems();
    });
    bc.appendChild(back);
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = "🎵 " + (opts.musicAlbumView.album || "Album");
    bc.appendChild(cur);
    if (opts.musicAlbumView.artist) {
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = opts.musicAlbumView.artist;
      bc.appendChild(count);
    }
    return;
  }

  if (state.personFilter) {
    const back = document.createElement("button");
    back.className = "back-btn";
    back.textContent = "←";
    if (opts.personFilterShow) {
      // Innerhalb einer Show-Sammelkachel: ← geht zurück zur Personen-Übersicht
      // (Filme+Serien-Kacheln), NICHT den Person-Filter ganz verlassen.
      back.title = "Zurück zur Übersicht";
      back.addEventListener("click", () => { state.personFilterShow = null; loadItems(); });
    } else {
      back.title = "Person-Filter aufheben";
      back.addEventListener("click", clearPersonView);
    }
    bc.appendChild(back);
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = opts.personFilterShow
      ? `🎭 ${state.personFilter.name} · 📺 ${opts.personFilterShow.folder}`
      : "🎭 " + state.personFilter.name;
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Treffer)`;
    }
    bc.appendChild(count);
    return;
  }

  if (opts.collectionsRoot || opts.collectionName) {
    if (opts.collectionName) {
      const back = document.createElement("button");
      back.className = "back-btn";
      back.title = "Zurück zu allen Sammlungen";
      back.textContent = "←";
      back.addEventListener("click", () => {
        state.currentCollection = null;
        loadItems();
      });
      bc.appendChild(back);
    }
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = opts.collectionName ? ("📚 " + opts.collectionName) : "📚 Sammlungen";
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      const label = opts.collectionName ? "Filme" : "Sammlungen";
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} ${label})`;
    }
    bc.appendChild(count);
    return;
  }

  if (opts.tpFailedView) {
    const cur = document.createElement("span");
    cur.className = "current";
    cur.innerHTML = `${ICON_FILM_SVG} Trickplay-Fehler`;
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Videos)`;
    }
    bc.appendChild(count);
    const close = document.createElement("button");
    close.className = "back-btn";
    close.style.marginLeft = "auto";
    close.title = "Schließen — zurück zu Trickplay verwalten";
    close.textContent = "✕";
    close.addEventListener("click", exitTrickplayFailedView);
    bc.appendChild(close);
    return;
  }

  if (opts.favoriteView) {
    const lib = state.libraries.find(l => l.id == state.currentLibrary);
    const libName = lib ? lib.name : "";
    // Zurück-Button + Ordner-Scope wie bei den Flat-Sorts: in einem Unterordner
    // wirkt der Favoriten-Filter nur nach unten in diesem Ordner (rekursiv).
    if (state.currentFolder) {
      const back = document.createElement("button");
      back.className = "back-btn";
      back.title = "Eine Ebene zurück";
      back.textContent = "←";
      back.addEventListener("click", () => {
        const segs = (state.currentFolder || "").split("/");
        if (segs.length > 1) {
          state.currentFolder = segs.slice(0, -1).join("/");
          state.currentFolderDrilldown = true;
        } else {
          state.currentFolder = null;
          state.currentFolderDrilldown = false;
        }
        loadItems();
      });
      bc.appendChild(back);
    }
    let where = libName ? `${libIcon(lib)} ${libName}` : "";
    if (state.currentFolder) {
      const folderName = state.currentFolder.split("/").filter(Boolean).pop() || state.currentFolder;
      where = where ? `${where} / ${folderName}` : folderName;
    }
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = where ? `♥ Favoriten in ${where}` : "♥ Favoriten";
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Videos)`;
    }
    bc.appendChild(count);
    return;
  }

  if (opts.flatSortView) {
    const labels = {
      played:   "🕘 Zuletzt abgespielt",
      added:    "🆕 Zuletzt hinzugefügt",
      duration: "⏱ Nach Laufzeit",
      released: "📅 Nach Veröffentlichung",
      filename: "🔤 Nach Dateiname",
    };
    const label = labels[opts.flatSortView] || "Sortiert";
    const lib = state.libraries.find(l => l.id == state.currentLibrary);
    const libName = lib ? lib.name : "";
    // Zurück-Button: nur in einem Unterordner (im Library-Root gibt's nichts,
    // wohin man zurückgehen könnte). Gleiche "eine Ebene hoch"-Logik wie die
    // normale Ordner-Navigation weiter unten.
    if (state.currentFolder) {
      const back = document.createElement("button");
      back.className = "back-btn";
      back.title = "Eine Ebene zurück";
      back.textContent = "←";
      back.addEventListener("click", () => {
        const segs = (state.currentFolder || "").split("/");
        if (segs.length > 1) {
          state.currentFolder = segs.slice(0, -1).join("/");
          state.currentFolderDrilldown = true;
        } else {
          state.currentFolder = null;
          state.currentFolderDrilldown = false;
        }
        loadItems();
      });
      bc.appendChild(back);
    }
    // Scope anzeigen: im Library-Root die Lib, in einem Unterordner der Ordner
    // (der Flat-Sort wirkt dann nur nach unten in diesem Ordner, nicht library-weit).
    let where = libName ? `${libIcon(lib)} ${libName}` : "";
    if (state.currentFolder) {
      const folderName = state.currentFolder.split("/").filter(Boolean).pop() || state.currentFolder;
      where = where ? `${where} / ${folderName}` : folderName;
    }
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = where ? `${label} in ${where}` : label;
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Videos)`;
    }
    bc.appendChild(count);
    return;
  }

  if (opts.duplicatesView) {
    // Zwei Varianten: fileDupes = Datei-basiert, gescoped auf DIESE Library +
    // aktuellen Ordner (braucht Zurück-Pfeil wie die Flat-Sorts). Sonst =
    // metadata_id-basiert, library-übergreifend über alle Libs gleichen Kinds
    // (kein sinnvoller "zurück"-Zielort, kein Pfeil).
    if (opts.fileDupes && state.currentFolder) {
      const back = document.createElement("button");
      back.className = "back-btn";
      back.title = "Eine Ebene zurück";
      back.textContent = "←";
      back.addEventListener("click", () => {
        const segs = (state.currentFolder || "").split("/");
        if (segs.length > 1) {
          state.currentFolder = segs.slice(0, -1).join("/");
          state.currentFolderDrilldown = true;
        } else {
          state.currentFolder = null;
          state.currentFolderDrilldown = false;
        }
        loadItems();
      });
      bc.appendChild(back);
    }
    const kindLabel = opts.duplicatesKind === "movies" ? "Filme"
      : opts.duplicatesKind === "tv" ? "Serien"
      : opts.duplicatesKind === "private" ? "Privatvideos"
      : "Bibliotheken";
    const cur = document.createElement("span");
    cur.className = "current";
    if (opts.fileDupes) {
      const lib = state.libraries.find(l => l.id == state.currentLibrary);
      const libName = lib ? lib.name : "";
      let where = libName ? `${libIcon(lib)} ${libName}` : "";
      if (state.currentFolder) {
        const folderName = state.currentFolder.split("/").filter(Boolean).pop() || state.currentFolder;
        where = where ? `${where} / ${folderName}` : folderName;
      }
      cur.textContent = `⧉ Duplikate in ${where}`;
    } else {
      cur.textContent = `⧉ Duplikate (alle ${kindLabel})`;
    }
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Dateien)`;
    }
    bc.appendChild(count);
    return;
  }

  if (opts.multiVersionView) {
    const lib = state.libraries.find(l => l.id == state.currentLibrary);
    const libName = lib ? lib.name : "";
    const scope = state.currentFolder ? `Ordner „${state.currentFolder}"` : `Bibliothek ${libName}`;
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = `🔀 Mehrere Versionen — ${scope}`;
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Titel)`;
    }
    bc.appendChild(count);
    return;
  }

  if (opts.interlacedView) {
    const lib = state.libraries.find(l => l.id == state.currentLibrary);
    const libName = lib ? lib.name : "";
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = libName ? `🪤 Interlaced in ${libIcon(lib)} ${libName}` : "🪤 Interlaced";
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Dateien)`;
    }
    bc.appendChild(count);
    return;
  }

  if (opts.simNamesView) {
    const lib = state.libraries.find(l => l.id == state.currentLibrary);
    const libName = lib ? lib.name : "";
    const scope = state.currentFolder ? `Ordner „${state.currentFolder}"` : `Bibliothek ${libName}`;
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = `≈ Ähnliche Dateinamen (Auflösung + Länge gleich) — ${scope}`;
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Treffer)`;
    }
    bc.appendChild(count);
    return;
  }

  if (!state.currentLibrary) return;
  const lib = state.libraries.find(l => l.id == state.currentLibrary);
  const libName = lib ? lib.name : "Bibliothek";

  if (state.currentFolder === null) {
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = `${libIcon(lib)} ${libName}`;
    bc.appendChild(cur);
    const count = document.createElement("span");
    count.className = "count";
    count.id = "bc-count";
    bc.appendChild(count);
    if (opts.searchCount !== undefined && opts.searchCount !== null) {
      count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Treffer)`;
      appendFuzzyExtraButton(bc, opts);
    } else {
      loadCount(count, lib.id, "");
    }
    renderDeleteWatchedExceptLastButton(bc, lib, "");

    const toolbar = document.createElement("div");
    toolbar.className = "toolbar";
    bc.appendChild(toolbar);
    // Trickplay (Hover-Vorschau) ist ein Video-Konzept — Musik-Items haben
    // keinen Video-Stream, ein aktivierter Trickplay-Job für eine
    // Musik-Bibliothek liefe endlos (jeder Titel scheitert, aber der Worker
    // versucht es bei jedem Lauf erneut). User-Bericht 2026-09-04: "Das
    // startet jedes mal".
    if (lib && lib.kind !== "music") renderTrickplayToolbar(toolbar, lib.id, "");
    return;
  }

  // Zurück-Button: eine Ebene hoch. Im Staffel-Drilldown (currentSeason
  // gesetzt) geht's zuerst zurück zur Staffel-Übersicht, dann ins Parent-Folder.
  const back = document.createElement("button");
  back.className = "back-btn";
  back.title = "Eine Ebene zurück";
  back.textContent = "←";
  back.addEventListener("click", () => {
    if (state.currentSeason != null) {
      state.currentSeason = null;
      loadItems();
      return;
    }
    const segs = (state.currentFolder || "").split("/");
    if (segs.length > 1) {
      state.currentFolder = segs.slice(0, -1).join("/");
      state.currentFolderDrilldown = true;
    } else {
      state.currentFolder = null;
      state.currentFolderDrilldown = false;
    }
    loadItems();
  });
  bc.appendChild(back);

  const home = document.createElement("a");
  home.textContent = `${libIcon(lib)} ${libName}`;
  home.addEventListener("click", () => {
    state.currentFolder = null;
    state.currentFolderDrilldown = false;
    loadItems();
  });
  bc.appendChild(home);

  // Pfadsegmente klickbar rendern
  const segs = state.currentFolder.split("/");
  const seasonActive = state.currentSeason != null;
  for (let i = 0; i < segs.length; i++) {
    const sep = document.createElement("span"); sep.className = "sep"; sep.textContent = "›"; bc.appendChild(sep);
    const isLast = i === segs.length - 1;
    if (!isLast || seasonActive) {
      // Alle Segmente außer dem letzten sind immer klickbar; beim letzten
      // nur, wenn wir gerade tiefer (in einer Staffel) sind — dann soll
      // der Klick zurück zur Serien-Übersicht führen.
      const link = document.createElement("a");
      link.textContent = segs[i];
      const subPath = segs.slice(0, i + 1).join("/");
      link.addEventListener("click", () => {
        if (isLast) {
          state.currentSeason = null;
          loadItems();
          return;
        }
        state.currentFolder = subPath;
        state.currentFolderDrilldown = true;
        state.currentSeason = null;
        loadItems();
      });
      bc.appendChild(link);
    } else {
      const cur = document.createElement("span");
      cur.className = "current";
      cur.textContent = segs[i];
      bc.appendChild(cur);
    }
  }
  // Staffel als zusätzliche Breadcrumb-Stufe anzeigen
  if (seasonActive) {
    const sep = document.createElement("span"); sep.className = "sep"; sep.textContent = "›"; bc.appendChild(sep);
    const cur = document.createElement("span");
    cur.className = "current";
    cur.textContent = `Staffel ${state.currentSeason}`;
    bc.appendChild(cur);
  }
  const count = document.createElement("span"); count.className = "count"; count.id = "bc-count";
  bc.appendChild(count);
  if (opts.searchCount !== undefined && opts.searchCount !== null) {
    count.textContent = `(${opts.searchCount.toLocaleString("de-DE")} Treffer)`;
    appendFuzzyExtraButton(bc, opts);
  } else {
    loadCount(count, lib.id, state.currentFolder);
  }
  renderDeleteWatchedExceptLastButton(bc, lib, state.currentFolder);

  const toolbar = document.createElement("div");
  toolbar.className = "toolbar";
  bc.appendChild(toolbar);

  if (lib && lib.kind === "tv") {
    const btn = document.createElement("button");
    btn.textContent = "Serie zuordnen…";
    btn.addEventListener("click", () => openMatchFolder(lib.id, state.currentFolder));
    toolbar.appendChild(btn);
  }
  if (lib && state.me && state.me.isAdmin && state.currentFolder) {
    renderFolderCollectionToggle(toolbar, lib.id, state.currentFolder);
  }

  if (lib && lib.kind !== "music") renderTrickplayToolbar(toolbar, lib.id, state.currentFolder);
}

// renderFolderCollectionToggle (Admin, seit 1.4.57): Ordner als eigene Kachel
// unter „📚 Sammlungen" an-/abmelden. Die Kachel öffnet den Ordner immer in der
// Ordner-Ansicht (Tatort nach Kommissar), unabhängig von der Staffel-Ansicht
// unter „Serien" — siehe internal/store/folder_collections.go.
async function renderFolderCollectionToggle(toolbar, libId, folder) {
  let enabled = false;
  try {
    const d = await api(`/api/collections/folder?libraryId=${libId}&folder=${encodeURIComponent(folder)}`);
    enabled = !!d.enabled;
  } catch { return; }
  const btn = document.createElement("button");
  const paint = () => {
    btn.textContent = enabled ? "📚 Sammlung ✓" : "📚 Als Sammlung";
    btn.title = enabled
      ? "Dieser Ordner hat eine eigene Kachel unter „Sammlungen“ (Ordner-Ansicht). Klick entfernt sie wieder."
      : "Eigene Kachel unter „Sammlungen“ anlegen, die diesen Ordner immer in der Ordner-Ansicht öffnet.";
    btn.classList.toggle("active", enabled);
  };
  paint();
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await api("/api/collections/folder", { method: "PUT", body: JSON.stringify({ libraryId: libId, folder, enabled: !enabled }) });
      enabled = !enabled;
      paint();
      showToast(enabled ? "Kachel unter „Sammlungen“ angelegt" : "Kachel unter „Sammlungen“ entfernt", { kind: "success" });
    } catch (e) {
      appAlert("Fehler: " + e.message);
    } finally {
      btn.disabled = false;
    }
  });
  toolbar.appendChild(btn);
}

async function renderTrickplayToolbar(toolbar, libId, folder) {
  let data;
  try {
    data = await api(`/api/libraries/${libId}/trickplay/status?folder=${encodeURIComponent(folder)}`);
  } catch (e) { return; }
  const label = folder === "" ? "Trickplay (ganze Bibliothek)" : "Trickplay";
  const wrap = document.createElement("label");
  wrap.title = folder === ""
    ? "Vorschau-Thumbnails für ALLE Videos dieser Bibliothek generieren"
    : "Vorschau-Thumbnails für diesen Ordner generieren";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = !!data.enabled;
  cb.addEventListener("change", async () => {
    try {
      await api(`/api/libraries/${libId}/trickplay`, {
        method: "PUT",
        body: JSON.stringify({ folder, enabled: cb.checked }),
      });
      renderBreadcrumb();
      if (cb.checked) {
        startTrickplayPoll(libId, folder);
        setTimeout(checkTrickplayWorker, 500);
      }
    } catch (e) { appAlert(e.message); cb.checked = !cb.checked; }
  });
  wrap.appendChild(cb);
  wrap.appendChild(document.createTextNode(" " + label));
  toolbar.appendChild(wrap);

  if (data.enabled) {
    const status = document.createElement("span");
    status.className = "status";
    status.id = `trickplay-status-${libId}-${encodeURIComponent(folder || "__lib__")}`;
    renderTrickplayStatusInto(status, data);
    toolbar.appendChild(status);
    startTrickplayPoll(libId, folder);
  }
}

function renderTrickplayStatusInto(el, data) {
  const pct = data.total > 0 ? Math.round(data.done * 100 / data.total) : 0;
  el.innerHTML = `
    ${data.done}/${data.total}${data.failed ? ` · ⚠ ${data.failed}` : ""}
    <span class="progress"><div style="width:${pct}%"></div></span>
  `;
}

async function startTrickplayPoll(libId, folder) {
  if (state.trickplayPoll) clearInterval(state.trickplayPoll);
  // library-level: currentFolder === null ↔ folder === ""
  state.trickplayPoll = setInterval(async () => {
    const sameFolder = (folder === "" && state.currentFolder === null)
                    || state.currentFolder === folder;
    if (!sameFolder || state.currentLibrary != libId) {
      clearInterval(state.trickplayPoll);
      state.trickplayPoll = null;
      return;
    }
    try {
      const data = await api(`/api/libraries/${libId}/trickplay/status?folder=${encodeURIComponent(folder)}`);
      const key = `trickplay-status-${libId}-${encodeURIComponent(folder || "__lib__")}`;
      const el = document.getElementById(key);
      if (el) renderTrickplayStatusInto(el, data);
      if (data.done >= data.total && data.pending === 0) {
        clearInterval(state.trickplayPoll);
        state.trickplayPoll = null;
      }
    } catch (e) { console.warn(e); }
  }, 3000);
}

// --- Ermittler-Katalog (Tatort, seit 1.4.65) ---
// Fehlende Folgen je Kommissar aus dem Wikipedia-Katalog des Servers
// (GET /api/libraries/{id}/catalog, internal/catalog). Greift nur innerhalb
// einer erzwungenen Ordner-Ansicht (Tatort-Sammlung bzw. Kommissar-Klick).

function renderCatalogMissingCard(e) {
  const el = document.createElement("article");
  el.className = "card card--poster collection-part is-missing";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  const team = (e.ermittler || []).join(" / ");
  const date = e.date ? e.date.split("-").reverse().join(".") : "";
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="/placeholder.svg">
      <span class="missing-badge" title="Folge nicht in der Bibliothek">Fehlt</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(e.title)}">${escapeHTML(e.title)}</div>
      <div class="card-meta">
        <span class="episode-code">Nr. ${escapeHTML(e.nr)}</span>
        ${date ? `<span>${date}</span>` : ""}
        <span style="color:#ef4444;font-weight:600">Fehlt</span>
      </div>
      <div class="card-group">${escapeHTML(team)}</div>
    </div>
  `;
  el.addEventListener("click", () => {
    appAlert(`Tatort Nr. ${e.nr}: ${e.title}\n${e.sender || ""}${date ? " · Erstausstrahlung " + date : ""}\nErmittler: ${team}\n\nFehlt in der Bibliothek.`);
  });
  return el;
}

// catalogContext: liefert {libId, top, sub} wenn der aktuelle Ordner in einer
// erzwungenen Ordner-Ansicht liegt, sonst null.
function catalogContext() {
  const fv = state.forcedFolderView;
  const f = state.currentFolder || "";
  if (!fv || fv.libraryId != state.currentLibrary || !f) return null;
  if (f !== fv.folder && !f.startsWith(fv.folder + "/")) return null;
  const [top, sub] = f.split("/");
  return { libId: state.currentLibrary, top, sub: sub || "" };
}

// applyCatalogGaps: nach dem normalen Grid-Render aufrufen. Kommissar-Ordner →
// „Fehlt"-Kacheln in die Zeitleiste einsortieren + Zähler im Breadcrumb.
// Serien-Ordner (Tatort-Sammlung) → Abschnitt „Ermittler ohne eigenen Ordner".
async function applyCatalogGaps(grid, stale) {
  const ctx = catalogContext();
  if (!ctx) return;
  let data;
  try {
    data = await api(`/api/libraries/${ctx.libId}/catalog?folder=${encodeURIComponent(state.currentFolder)}`);
  } catch { return; }
  if (stale() || !data || !data.available) return;

  if (!ctx.sub) {
    const loose = (data.groups || []).filter(g => !g.folder);
    if (!loose.length) return;
    const h = document.createElement("div");
    h.className = "person-section-title";
    h.textContent = `🕵 Ermittler ohne eigenen Ordner (${loose.length})`;
    grid.appendChild(h);
    for (const g of loose) grid.appendChild(renderCatalogTeamCard(ctx, g));
    return;
  }

  const count = $("#bc-count") || document.querySelector("#breadcrumb .count");
  if (count && data.total) count.textContent += ` · ${data.owned}/${data.total} Folgen vorhanden`;
  const missing = data.missing || [];
  if (!missing.length) return;
  // In die chronologische Reihenfolge einsortieren, wenn nach Erstausstrahlung
  // aufsteigend sortiert wird — sonst hinten anhängen.
  const byId = new Map((state.lastRenderedItems || []).map(it => [String(it.id), it]));
  const chrono = $("#sortSelect").value === "released" && effectiveSortDir() === "asc";
  const cards = [...grid.querySelectorAll(":scope > .card:not(.folder)")];
  const dateOf = c => {
    const it = byId.get(c.dataset.itemId);
    const d = it && it.metadata && it.metadata.releaseDate;
    return d ? String(d).slice(0, 10) : "";
  };
  for (const e of missing) {
    const card = renderCatalogMissingCard(e);
    const before = chrono ? cards.find(c => { const d = dateOf(c); return d && d > e.date; }) : null;
    if (before) grid.insertBefore(card, before);
    else grid.appendChild(card);
  }
}

function renderCatalogTeamCard(ctx, g) {
  const el = document.createElement("article");
  el.className = "card folder card--poster collection-part is-missing";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  el.innerHTML = `
    <div class="thumb">
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="/placeholder.svg">
      <span class="folder-count">${g.owned}/${g.total} Folge${g.total === 1 ? "" : "n"}</span>
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(g.team)}">${escapeHTML(g.team)}</div>
      <div class="card-meta"><span>kein eigener Ordner</span></div>
    </div>
  `;
  const open = () => {
    state.catalogTeam = { libraryId: ctx.libId, folder: ctx.top, team: g.team };
    loadItems();
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (ev) => { if (ev.key === "Enter") open(); });
  return el;
}

// renderCatalogTeamView: alle Folgen eines Teams ohne eigenen Ordner.
async function renderCatalogTeamView(grid, stale) {
  const ct = state.catalogTeam;
  grid.innerHTML = `<div class="empty">Lädt…</div>`;
  let data;
  try {
    data = await api(`/api/libraries/${ct.libraryId}/catalog?folder=${encodeURIComponent(ct.folder)}&team=${encodeURIComponent(ct.team)}`);
  } catch (e) { if (!stale()) grid.innerHTML = `<div class="empty">Fehler: ${escapeHTML(e.message)}</div>`; return; }
  if (stale()) return;
  grid.innerHTML = "";
  const head = document.createElement("div");
  head.className = "person-section-title";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "back-btn";
  back.textContent = "←";
  back.title = "Zurück zur Übersicht";
  back.addEventListener("click", () => { state.catalogTeam = null; loadItems(); });
  head.appendChild(back);
  head.appendChild(document.createTextNode(` 🕵 ${ct.team} — ${data.owned || 0}/${data.total || 0} Folgen vorhanden`));
  grid.appendChild(head);
  for (const e of (data.missing || [])) grid.appendChild(renderCatalogMissingCard(e));
  state.lastRenderedItems = [];
}
