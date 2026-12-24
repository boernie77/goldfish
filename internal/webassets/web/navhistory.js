// navhistory.js — Browser-„Zurück" (auch Maustaste/Wischgeste) bleibt in Goldfish.
//
// Zwei Arten von Verlaufseinträgen:
//   - Ansicht: jeder neue Ort (Bibliothek, Ordner, Staffel, Album, Sammlung, …)
//     bekommt beim loadItems() einen Eintrag samt Kopie der Nav-Felder.
//   - Fenster: solange Dialog/Player/Bildbetrachter/Menü offen ist, liegt EIN
//     Zusatzeintrag obenauf. „Zurück" verbraucht ihn und schließt das Fenster.
// Auf dem ersten Eintrag (Startseite) verlässt „Zurück" die Seite wie gewohnt.
const NavHistory = (() => {
  const FIELDS = ["homeView", "currentLibrary", "currentFolder", "currentFolderDrilldown",
    "currentSeason", "currentAlbum", "musicAllTracks", "collectionsView", "currentCollection",
    "playlistsView", "currentPlaylist", "playlistReturnNav", "personFilter", "personFilterShow",
    "personFilterBackup", "catalogTeam", "tpFailedView", "tpFailedReturnNav"];

  let active = false;
  let current = null;     // zuletzt bekannter history.state
  let ownMove = false;    // eigenes back()/forward() unterwegs
  let timer = null;
  let dialogs = [];       // offene Dialoge in Öffnungsreihenfolge

  const snapshot = () => JSON.parse(JSON.stringify(
    Object.fromEntries(FIELDS.map(f => [f, state[f] === undefined ? null : state[f]]))));
  const viewKey = () => [navKey(), !!state.musicAllTracks,
    state.catalogTeam ? state.catalogTeam.team : "", !!state.tpFailedView].join("|");

  function write(method, entry) {
    current = entry;
    history[method](entry, "");
  }
  function move(delta) {
    ownMove = true;
    history.go(delta);
  }

  // Aus loadItems(): aktuellen Ort im Verlauf festhalten.
  function record() {
    if (!active || ownMove) return;
    const key = viewKey();
    const h = history.state;
    if (h.key === key) return write("replaceState", { ...h, snap: snapshot() });
    const entry = { gf: true, key, prev: h.key, snap: snapshot() };
    // Aus einem Fenster heraus navigiert: dessen Zusatzeintrag wiederverwenden.
    if (h.overlay) return write("replaceState", entry);
    // ← in der Leiste führt zum vorigen Ort: Verlauf zurück statt verlängern.
    if (h.prev === key) return move(-1);
    write("pushState", entry);
  }

  // Nach dem Rendern: loadItems kann Ansicht/Staffel selbst korrigieren.
  function settle() {
    if (!active || ownMove) return;
    write("replaceState", { ...history.state, key: viewKey(), snap: snapshot() });
  }

  const drawerOpen = () => $("#settingsMenu").classList.contains("open");
  function overlayOpen() {
    return drawerOpen() || imageViewerIsOpen() || !!document.querySelector("dialog[open]");
  }

  function closeTopOverlay() {
    if (drawerOpen()) return $("#drawerClose").click();
    if (imageViewerIsOpen()) return closeImageViewer();
    trackDialogs();
    const dlg = dialogs[dialogs.length - 1];
    if (!dlg) return;
    // „cancel" wie bei Escape, damit wartende Rückfragen aufgelöst werden.
    dlg.dispatchEvent(new Event("cancel", { cancelable: true }));
    if (dlg.open) dlg.close();
  }

  function trackDialogs() {
    const open = [...document.querySelectorAll("dialog[open]")];
    dialogs = dialogs.filter(d => open.includes(d)).concat(open.filter(d => !dialogs.includes(d)));
  }

  // Zusatzeintrag an den tatsächlichen Fensterzustand angleichen. Verzögert,
  // damit „Dialog zu, Player auf" nicht als Schließen zählt.
  function scheduleSync() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (ownMove) return scheduleSync();
      const open = overlayOpen();
      const h = history.state;
      if (open && !h.overlay) write("pushState", { ...h, overlay: true });
      else if (!open && h.overlay) move(-1);
    }, 250);
  }

  function restore(entry) {
    if (entry.key === viewKey()) return;
    const leavingLibrary = state.currentLibrary !== entry.snap.currentLibrary;
    if (leavingLibrary) resetFilters();
    Object.assign(state, JSON.parse(JSON.stringify(entry.snap)));
    const sel = $("#librarySelect");
    if (sel) sel.value = state.currentPlaylist ? "pl:" + state.currentPlaylist
      : state.currentLibrary ? "lib:" + state.currentLibrary : "";
    if (leavingLibrary) restoreFiltersForContext();
    loadItems();
  }

  function onPop(e) {
    const left = current;
    current = e.state;
    if (!e.state || !e.state.gf) return;
    if (ownMove) {
      ownMove = false;
      scheduleSync();
      return;
    }
    if (overlayOpen()) {
      closeTopOverlay();
      // Zusatzeintrag noch nicht angelegt: den Ansichtswechsel zurücknehmen.
      if (!left.overlay) move(1);
      scheduleSync();
      return;
    }
    if (e.state.overlay) write("replaceState", { ...e.state, overlay: false });
    restore(e.state);
  }

  function start() {
    history.scrollRestoration = "manual";
    write("replaceState", { gf: true, key: viewKey(), prev: null, snap: snapshot() });
    active = true;
    window.addEventListener("popstate", onPop);
    new MutationObserver((muts) => {
      if (!muts.some(m => m.target.matches("dialog, .image-viewer, #settingsMenu"))) return;
      trackDialogs();
      scheduleSync();
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open", "class"] });
  }

  return { start, record, settle };
})();
