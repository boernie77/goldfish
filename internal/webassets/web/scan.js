// scan.js — Scan-Aktionen + globale Statusleisten (Scan + Trickplay).
//
// Reihenfolge in index.html:
//   helpers → dialogs → api → cast → player-components → cards → views →
//   grid → player → admin → playlists → scan → app
//
// Public Functions:
//   Scan-Aktionen + Status:
//     startScan, startScanAll, cancelScan, scanStatusBar (statusbar-Renderer
//     fuer „Scanne … x/y"-Bottom-Leiste mit Progress + Cancel)
//   Globale Trickplay-Statusleiste:
//     checkTrickplayWorker (Polling), trickplayStatusBar (Renderer mit
//     „Trickplay … (item.title)"-Anzeige + Cancel-Button)

// --- Scan ---

async function startScan(mode = "incremental") {
  // mode: "incremental" | "force" | "folder" | "folder-force" | "all" | "all-force"
  try {
    if (mode === "all" || mode === "all-force") {
      // Die Berichte aller Bibliotheken sammelt der Server selbst
      // (batchSummaries im Scan-Status, seit 2026-09-27) — unabhängig davon,
      // ob dieser Tab die ganze Zeit offen bleibt.
      const qs = mode === "all-force" ? "?force=true" : "";
      await api(`/api/scan/all${qs}`, { method: "POST" });
    } else {
      if (!state.currentLibrary) {
        appAlert("Keine Bibliothek gewählt.");
        return;
      }
      const params = new URLSearchParams();
      if (mode === "force" || mode === "folder-force") params.set("force", "true");
      if (mode === "folder" || mode === "folder-force") {
        if (!state.currentFolder) {
          appAlert("Kein Ordner offen.");
          return;
        }
        params.set("folder", state.currentFolder);
      }
      const qs = params.toString() ? "?" + params.toString() : "";
      await api(`/api/scan/${state.currentLibrary}${qs}`, { method: "POST" });
    }
  } catch (e) {
    appAlert("Scan konnte nicht gestartet werden: " + e.message);
    return;
  }
  pollScan();
}

// showScanSummary öffnet einen Modal-Dialog mit der Bilanz eines beendeten
// Scans. Stat-Kacheln und Folder-Zeilen sind klickbar — beim Klick wird die
// passende Pfad-Liste in einer Detail-Box unter den Kacheln eingeblendet.
// opts.backToAll: aus der Übersicht eines Durchlaufs über alle Bibliotheken
// geöffnet — dann oben ein Knopf zurück zur Übersicht (2026-09-27).
function showScanSummary(s, opts = {}) {
  if (!s) return;
  state.lastScanSummary = s;
  const head = $("#scanSummaryHead");
  const stats = $("#scanSummaryStats");
  const folders = $("#scanSummaryFolders");
  const detail = $("#scanSummaryDetail");
  if (!head || !stats || !folders || !detail) return;

  const dur = s.startedAt && s.finishedAt
    ? Math.max(0, Math.round((new Date(s.finishedAt) - new Date(s.startedAt)) / 1000))
    : 0;
  const scope = s.folder ? `Ordner <strong>${escapeHTML(s.folder)}</strong>` : "ganze Bibliothek";
  const backToAll = opts.backToAll && state.lastScanAllSummaries && state.lastScanAllSummaries.length > 1;
  head.innerHTML = `
    ${backToAll ? `<button type="button" class="scan-back-all">← Alle Bibliotheken</button>` : ""}
    <div><strong>${escapeHTML(s.libraryName || "?")}</strong> · ${scope}${s.force ? " · force" : ""}</div>
    <div class="hint">Dauer: ${dur}s · ${(new Date(s.finishedAt)).toLocaleTimeString()}</div>
    ${s.error ? `<div class="hint" style="color:#ef4444;margin-top:4px">Fehler: ${escapeHTML(s.error)}</div>` : ""}
  `;
  if (backToAll) {
    head.querySelector(".scan-back-all").addEventListener("click", () =>
      showScanAllSummary(state.lastScanAllSummaries, !!state.lastScanAllForce));
  }
  const foldersTitle = $("#scanSummaryFoldersTitle");
  if (foldersTitle) foldersTitle.textContent = "Pro Ordner";

  // Klickbare Stat-Kacheln. „Übersprungen" + „Gesamt" haben keine Pfad-Liste,
  // sind also nicht interaktiv.
  const cells = [
    { label: "🆕 Neu",          value: s.new || 0,     cls: "stat-new",  kind: "new" },
    { label: "🔄 Aktualisiert", value: s.updated || 0, cls: "stat-upd",  kind: "updated" },
    { label: "⏭ Übersprungen", value: s.skipped || 0, cls: "stat-skip", kind: null },
    { label: `${ICON_TRASH_SVG} Entfernt`, value: s.removed || 0, cls: "stat-del",  kind: "removed" },
    { label: "Gesamt",          value: s.total || 0,   cls: "stat-total", kind: null },
  ];
  stats.innerHTML = cells.map(c => {
    const interactive = c.kind && c.value > 0;
    return `<div class="scan-stat ${c.cls} ${interactive ? "is-clickable" : ""}" ${interactive ? `data-stat="${c.kind}"` : ""}>
       <div class="scan-stat-num">${c.value}</div>
       <div class="scan-stat-label">${c.label}</div>
     </div>`;
  }).join("");
  stats.querySelectorAll("[data-stat]").forEach(el => {
    el.addEventListener("click", () => showScanDetail(el.dataset.stat, null));
  });

  const pf = s.perFolder || {};
  const keys = Object.keys(pf).filter(k => {
    const v = pf[k] || {};
    return (v.new || 0) + (v.updated || 0) + (v.removed || 0) > 0;
  }).sort((a, b) => a.localeCompare(b));
  if (!keys.length) {
    folders.innerHTML = `<div class="hint">Keine Änderungen pro Ordner.</div>`;
  } else {
    folders.innerHTML = `
      <table class="scan-folder-table">
        <thead><tr><th>Ordner</th><th>Neu</th><th>Aktual.</th><th>Entfernt</th></tr></thead>
        <tbody>${keys.map(k => {
          const v = pf[k] || {};
          const name = k === "" ? "(Library-Root)" : escapeHTML(k);
          const dataK = k === "" ? "__root__" : k;
          return `<tr data-folder="${escapeHTML(dataK)}">
            <td><span class="scan-folder-name">${name}</span></td>
            <td class="scan-cell ${(v.new||0)>0?"clickable":""}" data-kind="new">${v.new || 0}</td>
            <td class="scan-cell ${(v.updated||0)>0?"clickable":""}" data-kind="updated">${v.updated || 0}</td>
            <td class="scan-cell ${(v.removed||0)>0?"clickable":""}" data-kind="removed">${v.removed || 0}</td>
          </tr>`;
        }).join("")}</tbody>
      </table>
    `;
    folders.querySelectorAll("td.scan-cell.clickable").forEach(td => {
      td.addEventListener("click", () => {
        const tr = td.closest("tr");
        const f = tr.dataset.folder === "__root__" ? "" : tr.dataset.folder;
        showScanDetail(td.dataset.kind, f);
      });
    });
  }

  detail.classList.add("hidden");
  detail.innerHTML = "";
  openScanSummaryDialog();
}

// Beim Wechsel zwischen Übersicht und Bibliotheks-Details ist der Dialog
// schon offen — showModal() auf einem offenen Dialog wirft je nach Browser.
function openScanSummaryDialog() {
  const dlg = $("#scanSummaryDialog");
  if (!dlg) return;
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
}

// showScanDetail blendet die Pfad-Liste für eine Kategorie (new/updated/removed)
// optional gefiltert auf einen Top-Level-Folder ein.
function showScanDetail(kind, folderFilter) {
  const s = state.lastScanSummary;
  if (!s) return;
  const detail = $("#scanSummaryDetail");
  if (!detail) return;
  const map = { new: s.newPaths || [], updated: s.updatedPaths || [], removed: s.removedPaths || [] };
  const labels = { new: "🆕 Neu", updated: "🔄 Aktualisiert", removed: `${ICON_TRASH_SVG} Entfernt` };
  let paths = map[kind] || [];
  if (folderFilter !== null && folderFilter !== undefined) {
    paths = paths.filter(p => {
      const top = p.split("/")[0] || "";
      return folderFilter === "" ? !p.includes("/") : top === folderFilter;
    });
  }
  if (!paths.length) {
    detail.innerHTML = `<div class="hint">Keine Pfade in dieser Kategorie.</div>`;
    detail.classList.remove("hidden");
    return;
  }
  const scopeLabel = folderFilter
    ? `${labels[kind]} in <strong>${escapeHTML(folderFilter)}</strong>`
    : (folderFilter === "" ? `${labels[kind]} im Library-Root` : labels[kind]);
  detail.innerHTML = `
    <div class="scan-detail-head">
      <span>${scopeLabel} · ${paths.length} Datei${paths.length === 1 ? "" : "en"}</span>
      <button type="button" class="scan-detail-close" aria-label="Schließen">✕</button>
    </div>
    <ul class="scan-detail-list">
      ${paths.slice(0, 500).map(p => `<li>${escapeHTML(p)}</li>`).join("")}
    </ul>
    ${paths.length > 500 ? `<div class="hint">… und ${paths.length - 500} weitere (Limit für die Anzeige).</div>` : ""}
  `;
  detail.classList.remove("hidden");
  detail.querySelector(".scan-detail-close").addEventListener("click", () => {
    detail.classList.add("hidden");
    detail.innerHTML = "";
  });
  // Sanft hochscrollen, damit der User die Liste direkt sieht
  detail.scrollIntoView({ behavior: "smooth", block: "center" });
}

// showScanAllSummary zeigt nach einem „Alle Bibliotheken"-Scan EINEN Dialog
// mit Aggregat-Counts oben + pro Lib eine eigene Sektion. Klick auf eine Lib
// blendet die per-Lib-Detail-Ansicht (ähnlich wie Single-Scan) inline ein.
function showScanAllSummary(summaries, force) {
  if (!summaries || !summaries.length) return;
  state.lastScanAllSummaries = summaries;
  state.lastScanAllForce = !!force;
  const head = $("#scanSummaryHead");
  const stats = $("#scanSummaryStats");
  const folders = $("#scanSummaryFolders");
  const detail = $("#scanSummaryDetail");
  if (!head || !stats || !folders || !detail) return;

  const totals = summaries.reduce((acc, s) => {
    acc.total   += s.total   || 0;
    acc.new     += s.new     || 0;
    acc.updated += s.updated || 0;
    acc.skipped += s.skipped || 0;
    acc.removed += s.removed || 0;
    return acc;
  }, { total: 0, new: 0, updated: 0, skipped: 0, removed: 0 });

  const earliest = summaries.reduce((a, s) => (!a || (s.startedAt && new Date(s.startedAt) < a)) ? new Date(s.startedAt) : a, null);
  const latest   = summaries.reduce((a, s) => (!a || (s.finishedAt && new Date(s.finishedAt) > a)) ? new Date(s.finishedAt) : a, null);
  const dur = (earliest && latest) ? Math.max(0, Math.round((latest - earliest) / 1000)) : 0;

  head.innerHTML = `
    <div><strong>Alle Bibliotheken</strong> · ${summaries.length} Lib${summaries.length === 1 ? "" : "s"} gescannt${force ? " · force" : ""}</div>
    <div class="hint">Gesamtdauer: ${dur}s${latest ? " · " + latest.toLocaleTimeString() : ""}</div>
    <div class="hint">Klick auf eine Bibliothek zeigt ihre Änderungen im Detail.</div>
  `;
  const foldersTitle = $("#scanSummaryFoldersTitle");
  if (foldersTitle) foldersTitle.textContent = "Pro Bibliothek";

  // Aggregat-Stats (nicht klickbar — die Pfade sind pro Lib aufgeteilt).
  const cells = [
    { label: "🆕 Neu",          value: totals.new,     cls: "stat-new" },
    { label: "🔄 Aktualisiert", value: totals.updated, cls: "stat-upd" },
    { label: "⏭ Übersprungen", value: totals.skipped, cls: "stat-skip" },
    { label: `${ICON_TRASH_SVG} Entfernt`, value: totals.removed, cls: "stat-del" },
    { label: "Gesamt",          value: totals.total,   cls: "stat-total" },
  ];
  stats.innerHTML = cells.map(c => `
    <div class="scan-stat ${c.cls}">
      <div class="scan-stat-num">${c.value}</div>
      <div class="scan-stat-label">${c.label}</div>
    </div>
  `).join("");

  // Pro Lib eine Zeile in einer Tabelle. Click auf Zellen öffnet die Detail-
  // Ansicht (Pfad-Liste der jeweiligen Lib).
  folders.innerHTML = `
    <table class="scan-folder-table">
      <thead><tr><th>Bibliothek</th><th>Neu</th><th>Aktual.</th><th>Entfernt</th><th>Übersp.</th><th>Gesamt</th></tr></thead>
      <tbody>${summaries.map((s, idx) => `
        <tr data-lib-idx="${idx}">
          <td><button type="button" class="scan-lib-link" title="Änderungen dieser Bibliothek im Detail">${escapeHTML(s.libraryName || "Bibliothek")}${s.error ? " ⚠" : ""} ›</button></td>
          <td class="scan-cell ${(s.new||0)>0?"clickable":""}" data-kind="new">${s.new || 0}</td>
          <td class="scan-cell ${(s.updated||0)>0?"clickable":""}" data-kind="updated">${s.updated || 0}</td>
          <td class="scan-cell ${(s.removed||0)>0?"clickable":""}" data-kind="removed">${s.removed || 0}</td>
          <td>${s.skipped || 0}</td>
          <td>${s.total || 0}</td>
        </tr>
      `).join("")}</tbody>
    </table>
  `;
  folders.querySelectorAll("td.scan-cell.clickable").forEach(td => {
    td.addEventListener("click", () => {
      const tr = td.closest("tr");
      const idx = Number(tr.dataset.libIdx);
      // Single-Lib-Detail-Ansicht öffnen, indem wir die globale lastScanSummary
      // temporär setzen und showScanDetail nutzen.
      state.lastScanSummary = summaries[idx];
      showScanDetail(td.dataset.kind, null);
    });
  });
  // Klick auf den Namen: volle Detailansicht dieser Bibliothek (Kennzahlen,
  // pro Ordner, Dateilisten) im selben Dialog, mit Weg zurück (2026-09-27).
  folders.querySelectorAll("button.scan-lib-link").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.closest("tr").dataset.libIdx);
      showScanSummary(summaries[idx], { backToAll: true });
    });
  });

  detail.classList.add("hidden");
  detail.innerHTML = "";
  openScanSummaryDialog();
}

function pollScan() {
  if (state.scanPoll) return;
  const bar = $("#scanStatus");
  // Stop a pending hide-timeout from a recently finished scan. Sonst
  // blendet es den Balken mitten im neuen Scan wieder weg.
  if (state.scanHideTimer) { clearTimeout(state.scanHideTimer); state.scanHideTimer = null; }
  // Sofortiger Placeholder, damit der Balken nicht den ALTEN Status
  // (z. B. „✓ Scan fertig …" vom vorigen Lauf) zeigt, bis der erste Poll
  // ~1 s spaeter mit echten Daten reinkommt.
  bar.innerHTML = `
    <div class="statusbar-row">
      <div class="statusbar-text">Scan startet…</div>
    </div>
  `;
  bar.classList.remove("hidden");

  state.scanPoll = setInterval(async () => {
    try {
      const st = await api("/api/scan/status");
      renderScanStatus(st);
      // Durchlauf über mehrere Bibliotheken: zwischen zwei Bibliotheken ist
      // `running` kurz false, `batchActive` bleibt aber true — weiter warten.
      if (st.running || st.batchActive) return;

      clearInterval(state.scanPoll);
      state.scanPoll = null;
      state.scanHideTimer = setTimeout(() => { bar.classList.add("hidden"); state.scanHideTimer = null; }, 4000);
      // Nach einem Durchlauf liefert der Server die Berichte ALLER
      // Bibliotheken (vorher sammelte das nur dieser Tab — wurde der Scan per
      // Zeitplan ausgelöst oder der Tab neu geladen, sah man nur die letzte
      // Bibliothek, User-Report 2026-09-27).
      const batch = st.batchSummaries || [];
      if (batch.length > 1) showScanAllSummary(batch, batch.some(s => s.force));
      else if (st.lastSummary) showScanSummary(st.lastSummary);
      loadItems();
    } catch (e) { console.warn(e); }
  }, 1000);
}

// Beim Boot + periodisch prüfen, ob ein Scan läuft (z.B. durch anderen Client getriggert
// oder serverseitig via /api/scan/all). Wenn ja → Polling-Bar anzeigen.
async function checkScanActive() {
  try {
    const st = await api("/api/scan/status");
    if (st.running || st.batchActive) {
      renderScanStatus(st);
      pollScan();
    }
  } catch (e) { console.warn(e); }
}

// --- Globale Trickplay-Statusleiste ---

function pollTrickplayWorker() {
  if (state.trickplayWorkerPoll) return;
  const bar = $("#trickplayStatus");
  bar.classList.remove("hidden");
  state.trickplayWorkerPoll = setInterval(async () => {
    try {
      const st = await api("/api/trickplay/status");
      renderTrickplayWorkerStatus(st);
      if (!st.running) {
        clearInterval(state.trickplayWorkerPoll);
        state.trickplayWorkerPoll = null;
        setTimeout(() => bar.classList.add("hidden"), 4000);
        loadItems();
      }
    } catch (e) { console.warn(e); }
  }, 2000);
}

function renderTrickplayWorkerStatus(st) {
  const bar = $("#trickplayStatus");
  if (!st.running) {
    bar.innerHTML = `${ICON_FILM_SVG} Trickplay-Lauf fertig: ${st.processed || 0} erfolgreich, ${st.failed || 0} Fehler`;
    return;
  }
  const total = st.total || 0;
  const done = (st.processed || 0) + (st.failed || 0);
  const pct = total ? Math.round(done * 100 / total) : 0;
  const cur = st.currentTitle ? ` · ${escapeHTML(st.currentTitle)}` : "";
  bar.innerHTML = `
    <div class="statusbar-row">
      <div class="statusbar-text">${ICON_FILM_SVG} Trickplay: ${st.processed || 0}/${total} verarbeitet${st.failed ? ` · ⚠ ${st.failed}` : ""}${cur}</div>
      <button class="statusbar-cancel" data-action="cancel-trickplay" title="Trickplay abbrechen">✕</button>
    </div>
    <div class="bar"><div style="width:${pct}%"></div></div>
  `;
}

async function checkTrickplayWorker() {
  try {
    const st = await api("/api/trickplay/status");
    if (st.running && st.total > 0) {
      renderTrickplayWorkerStatus(st);
      pollTrickplayWorker();
    }
  } catch {}
}

function renderScanStatus(st) {
  const bar = $("#scanStatus");
  const mode = st.force ? " (Force)" : "";
  const scope = st.folder ? ` · Ordner „${escapeHTML(st.folder)}"` : "";
  // Zwischen zwei Bibliotheken eines Durchlaufs nicht „fertig" anzeigen.
  if (!st.running && st.batchActive) {
    bar.innerHTML = `Nächste Bibliothek… (${st.batchDone || 0} von ${st.batchTotal || "?"} fertig)`;
    return;
  }
  if (!st.running && !st.lastError) {
    bar.innerHTML = `✓ Scan fertig${mode}${scope} (${st.done}/${st.total}, neu/aktualisiert: ${st.new || 0}, übersprungen: ${st.skipped || 0})`;
    return;
  }
  if (st.lastError) { bar.innerHTML = `✗ Fehler: ${escapeHTML(st.lastError)}`; return; }
  const pct = st.total ? Math.round(st.done * 100 / st.total) : 0;
  const name = st.current ? st.current.split("/").pop() : "";
  // Im Durchlauf über mehrere Bibliotheken: welche gerade dran ist.
  const batch = st.batchActive && st.batchTotal > 1
    ? ` · Bibliothek ${Math.min(st.batchDone + 1, st.batchTotal)} von ${st.batchTotal}` : "";
  bar.innerHTML = `
    <div class="statusbar-row">
      <div class="statusbar-text">Scanne${mode}${scope}${batch}… ${st.done}/${st.total} (neu ${st.new || 0} · übersprungen ${st.skipped || 0}) – ${escapeHTML(name)}</div>
      <button class="statusbar-cancel" data-action="cancel-scan" title="Scan abbrechen">✕</button>
    </div>
    <div class="bar"><div style="width:${pct}%"></div></div>
  `;
}


// --- Scan-Ausschlüsse (Ordner vom Auto-Scan ausschließen, seit 2026-09-09) ---
//
// Wirkt NUR auf den zeitgesteuerten Auto-Scan der gewählten Bibliothek —
// ein manueller ⟳-Scan ignoriert diese Liste bewusst und scannt immer alles
// (User-Vorgabe: manuell ausgelöste Scans sollen unabhängig davon sein, wo/
// wie ein Ordner gerade gemountet ist; siehe internal/scanner/scanner.go
// respectScanExcludes-Parameter). Server überspringt den Ordner beim
// Auto-Scan-Walk komplett UND schützt seine Bestands-Items dabei vor dem
// Orphan-Cleanup. Zeilen-Existenz = ausgeschlossen, PUT sofort bei Klick
// (kein "Übernehmen"-Schritt, gleiche Konvention wie der Introskip-Dialog).
// Baum-Rendering ist eine Kopie des Musters aus playlists.js
// (openShuffleScopeDialog/renderShuffleScopeTree) — lazy pro Ebene über
// GET /api/libraries/{id}/folders?parent=…, aber Single-Library statt
// library-übergreifend (Ausschlüsse sind pro Bibliothek gespeichert).

let scanExcludeTreeCache = {};      // `${libId}:${parent}` → Folder[]
let scanExcludeTreeExpanded = new Set(); // Set von `${libId}:${path}`
let scanExcludeCurrent = [];        // ausgeschlossene Ordner der aktuell gewählten Library

async function openScanExcludeDialog() {
  if (!state.libraries || !state.libraries.length) {
    appAlert("Keine Bibliothek verfügbar.");
    return;
  }
  scanExcludeTreeCache = {};
  scanExcludeTreeExpanded = new Set();
  const sel = $("#scanExcludeLibrarySelect");
  sel.innerHTML = state.libraries.map(l => `<option value="${l.id}">${escapeHTML(l.name)}</option>`).join("");
  const preferred = (state.currentLibrary && state.libraries.some(l => l.id == state.currentLibrary))
    ? state.currentLibrary : state.libraries[0].id;
  sel.value = preferred;
  if (!sel.dataset.wired) {
    sel.dataset.wired = "1";
    sel.addEventListener("change", async () => {
      scanExcludeTreeCache = {};
      scanExcludeTreeExpanded = new Set();
      await loadScanExcludeCurrent();
      await renderScanExcludeTree();
    });
  }
  await loadScanExcludeCurrent();
  await renderScanExcludeTree();
  $("#scanExcludeDialog").showModal();
}

async function loadScanExcludeCurrent() {
  const libId = Number($("#scanExcludeLibrarySelect").value);
  try {
    scanExcludeCurrent = await api(`/api/libraries/${libId}/scan-excludes`);
  } catch {
    scanExcludeCurrent = [];
  }
}

async function fetchScanExcludeTreeChildren(libId, parent) {
  const key = `${libId}:${parent}`;
  if (scanExcludeTreeCache[key]) return scanExcludeTreeCache[key];
  try {
    const folders = await api(`/api/libraries/${libId}/folders?parent=${encodeURIComponent(parent)}`);
    scanExcludeTreeCache[key] = folders || [];
  } catch {
    scanExcludeTreeCache[key] = [];
  }
  return scanExcludeTreeCache[key];
}

async function renderScanExcludeTreeLevel(libId, parent) {
  const folders = await fetchScanExcludeTreeChildren(libId, parent);
  if (!folders.length) return "";
  const rows = await Promise.all(folders.map(async (f) => {
    const path = f.name;
    const checked = scanExcludeCurrent.includes(path);
    const key = `${libId}:${path}`;
    const expanded = scanExcludeTreeExpanded.has(key);
    const label = path.split("/").pop();
    const childrenHtml = expanded
      ? `<ul class="move-tree-list">${await renderScanExcludeTreeLevel(libId, path)}</ul>`
      : "";
    return `
      <li class="move-tree-item">
        <div class="move-tree-row ${checked ? "is-checked" : ""}" data-path="${escapeHTML(path)}">
          <button type="button" class="move-tree-toggle ${expanded ? "is-open" : ""}" data-toggle="${escapeHTML(path)}">▸</button>
          <label class="move-tree-label"><input type="checkbox" data-path="${escapeHTML(path)}" ${checked ? "checked" : ""}> 📁 ${escapeHTML(label)}</label>
        </div>
        ${childrenHtml}
      </li>`;
  }));
  return rows.join("");
}

async function renderScanExcludeTree() {
  const libId = Number($("#scanExcludeLibrarySelect").value);
  const container = $("#scanExcludeTree");
  const rootChecked = scanExcludeCurrent.includes("");
  const childrenHtml = await renderScanExcludeTreeLevel(libId, "");
  const rootRow = `
    <div class="move-tree-row ${rootChecked ? "is-checked" : ""}" data-path="">
      <button type="button" class="move-tree-toggle move-tree-toggle--leaf"></button>
      <label class="move-tree-label"><input type="checkbox" data-path="" ${rootChecked ? "checked" : ""}> 🏠 (gesamte Bibliothek ausschließen)</label>
    </div>`;
  container.innerHTML = childrenHtml
    ? `${rootRow}<ul class="move-tree-list">${childrenHtml}</ul>`
    : `${rootRow}<div class="move-tree-empty">Keine Unterordner in dieser Bibliothek.</div>`;
  if (!container.dataset.wired) {
    container.dataset.wired = "1";
    container.addEventListener("click", handleScanExcludeTreeToggle);
    container.addEventListener("change", handleScanExcludeTreeCheck);
  }
}

async function handleScanExcludeTreeToggle(e) {
  const toggle = e.target.closest("[data-toggle]");
  if (!toggle) return;
  e.stopPropagation();
  const libId = Number($("#scanExcludeLibrarySelect").value);
  const path = toggle.dataset.toggle;
  const key = `${libId}:${path}`;
  if (scanExcludeTreeExpanded.has(key)) scanExcludeTreeExpanded.delete(key);
  else scanExcludeTreeExpanded.add(key);
  await renderScanExcludeTree();
}

async function handleScanExcludeTreeCheck(e) {
  const cb = e.target.closest('input[type="checkbox"]');
  if (!cb) return;
  const libId = Number($("#scanExcludeLibrarySelect").value);
  const path = cb.dataset.path;
  const excluded = cb.checked;
  const row = cb.closest(".move-tree-row");
  cb.disabled = true;
  try {
    await api(`/api/libraries/${libId}/scan-excludes`, {
      method: "PUT",
      body: JSON.stringify({ folder: path, excluded }),
    });
    if (excluded) {
      if (!scanExcludeCurrent.includes(path)) scanExcludeCurrent.push(path);
    } else {
      scanExcludeCurrent = scanExcludeCurrent.filter(p => p !== path);
    }
    if (row) row.classList.toggle("is-checked", excluded);
    showToast(excluded ? "Ordner vom Scan ausgeschlossen" : "Ausschluss aufgehoben", { kind: "success" });
    // Der Auto-Scan-Dialog liegt bei geöffnetem Sub-Dialog dahinter — Summary
    // dort live mitziehen, sonst zeigt sie beim Zurückkommen einen veralteten Stand.
    renderAutoScanExcludeSummary();
  } catch (err) {
    cb.checked = !excluded; // Rollback bei Fehler
    appAlert("Fehler: " + err.message);
  } finally {
    cb.disabled = false;
  }
}

// renderAutoScanExcludeSummary: kompakte Übersicht der aktuell ausgeschlossenen
// Ordner direkt im Auto-Scan-Dialog (User-Wunsch 2026-09-09: "sofort sehen",
// ohne extra den Sub-Dialog öffnen zu müssen). Holt die Liste pro Bibliothek
// über denselben GET-Endpoint wie der Baum-Dialog (kein neuer Server-Code
// nötig — bei der überschaubaren Anzahl Bibliotheken ist ein Call pro Lib
// unproblematisch). Wird beim Öffnen von #autoScanDialog UND nach jedem
// Toggle im Sub-Dialog neu gerufen, damit sie live bleibt.
async function renderAutoScanExcludeSummary() {
  const el = $("#autoScanExcludeSummary");
  if (!el) return;
  if (!state.libraries || !state.libraries.length) {
    el.textContent = "";
    return;
  }
  try {
    const results = await Promise.all(state.libraries.map(async (l) => {
      let folders = [];
      try { folders = await api(`/api/libraries/${l.id}/scan-excludes`); } catch { /* Lib evtl. ohne Zugriff */ }
      return { lib: l, folders: folders || [] };
    }));
    const withExcludes = results.filter(r => r.folders.length > 0);
    if (!withExcludes.length) {
      el.textContent = "🚫 Aktuell keine Ordner vom Auto-Scan ausgeschlossen.";
      return;
    }
    el.innerHTML = "🚫 Ausgeschlossen: " + withExcludes.map(r => {
      const names = r.folders.map(f => f === "" ? "(ganze Bibliothek)" : f);
      return `<strong>${escapeHTML(r.lib.name)}</strong>: ${names.map(escapeHTML).join(", ")}`;
    }).join(" &nbsp;·&nbsp; ");
  } catch {
    el.textContent = "";
  }
}
