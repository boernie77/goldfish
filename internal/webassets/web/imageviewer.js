// imageviewer.js -- Bilder in Bibliotheken mit "🖼 Bilder"-Schalter (images_enabled):
// Kachel im Grid + Vollbild-Betrachter (Pfeiltasten, Wischen, Diashow).
// Läuft über den gemeinsamen window-Scope (kein ES-Modul), siehe goldfish-web-ui.

function renderImageCard(im, idx, list) {
  const el = document.createElement("article");
  el.className = "card image-card card--portrait";
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  el.dataset.imageId = im.id;
  // Maße werden im Scan nicht gelesen (zu langsam) — stattdessen die Dateigröße.
  const dim = im.width && im.height
    ? `${im.width}×${im.height}`
    : (im.sizeBytes ? (im.sizeBytes / 1048576).toFixed(1).replace(".", ",") + " MB" : "");
  el._image = im;
  const selected = state.selectedImages.has(im.id);
  if (selected) el.classList.add("selected");
  el.innerHTML = `
    <div class="thumb">
      <div class="card-select" data-select>${selected ? "✓" : ""}</div>
      <img class="thumb-img" loading="lazy" decoding="async" alt="" src="/api/images/${im.id}/thumb">
    </div>
    <div class="card-body">
      <div class="card-title" title="${escapeHTML(im.title)}">${escapeHTML(im.title)}</div>
      <div class="card-meta"><span>🖼 ${escapeHTML(dim)}</span></div>
    </div>`;
  const open = () => openImageViewer(list, idx);
  // Auswahl (nur Admin, für „Löschen"): Klick auf die Checkbox startet den
  // Auswahl-Modus, darin markiert jeder Klick statt das Bild zu öffnen.
  const activate = (e) => {
    const admin = state.me && state.me.isAdmin;
    if (admin && (state.selectionMode || e.target.closest("[data-select]"))) {
      if (!state.selectionMode) setSelectionMode(true);
      toggleImageSelection(im, el, e, list);
      return;
    }
    open();
  };
  el.addEventListener("click", activate);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") activate(e); });
  return el;
}

const imageViewerState = { list: [], idx: 0, timer: null, el: null, z: { s: 1, x: 0, y: 0 } };
const IV_MAX_ZOOM = 8;

function ensureImageViewer() {
  if (imageViewerState.el) return imageViewerState.el;
  const el = document.createElement("div");
  el.id = "imageViewer";
  el.className = "image-viewer hidden";
  el.innerHTML = `
    <div class="iv-top">
      <span class="iv-count"></span>
      <span class="iv-title"></span>
      <button type="button" class="iv-btn iv-zoom-out" title="Verkleinern (−)">−</button>
      <button type="button" class="iv-btn iv-zoom-in" title="Vergrößern (+)">+</button>
      <button type="button" class="iv-btn iv-zoom-1" title="Originalgröße (1:1) / einpassen (0)">1:1</button>
      <button type="button" class="iv-btn iv-play" title="Diashow (Leertaste)">▶</button>
      <a class="iv-btn iv-orig" target="_blank" rel="noopener" title="Original öffnen">⤢</a>
      <button type="button" class="iv-btn iv-close" title="Schließen (Esc)">✕</button>
    </div>
    <button type="button" class="iv-nav iv-prev" title="Zurück (←)">‹</button>
    <img class="iv-img" alt="" draggable="false">
    <button type="button" class="iv-nav iv-next" title="Weiter (→)">›</button>`;
  document.body.appendChild(el);
  el.querySelector(".iv-close").addEventListener("click", closeImageViewer);
  el.querySelector(".iv-prev").addEventListener("click", () => stepImageViewer(-1));
  el.querySelector(".iv-next").addEventListener("click", () => stepImageViewer(1));
  el.querySelector(".iv-play").addEventListener("click", toggleImageSlideshow);
  // Klick auf den leeren Hintergrund schließt, Klick auf das Bild nicht.
  el.querySelector(".iv-zoom-in").addEventListener("click", () => ivZoomBy(1.5));
  el.querySelector(".iv-zoom-out").addEventListener("click", () => ivZoomBy(1 / 1.5));
  el.querySelector(".iv-zoom-1").addEventListener("click", ivToggleActualSize);
  bindImageViewerGestures(el);
  imageViewerState.el = el;
  return el;
}

// ---- Zoom & Verschieben (Pinch, Doppeltipp, Mausrad, Tasten) -----------------
// Transform am <img>: translate(x,y) scale(s), Ursprung = Bildmitte. Bei s=1
// blättert Wischen (links/rechts); ab s>1 verschiebt Ziehen das Bild.
function ivImg() { return imageViewerState.el && imageViewerState.el.querySelector(".iv-img"); }

function ivApply() {
  const z = imageViewerState.z, img = ivImg();
  if (!img) return;
  const vw = window.innerWidth, vh = window.innerHeight;
  const maxX = Math.max(0, (img.offsetWidth * z.s - vw) / 2);
  const maxY = Math.max(0, (img.offsetHeight * z.s - vh) / 2);
  z.x = Math.min(maxX, Math.max(-maxX, z.x));
  z.y = Math.min(maxY, Math.max(-maxY, z.y));
  img.style.transform = z.s === 1 ? "" : `translate(${z.x}px, ${z.y}px) scale(${z.s})`;
  imageViewerState.el.classList.toggle("iv-zoomed", z.s > 1.001);
}

function ivReset() { imageViewerState.z = { s: 1, x: 0, y: 0 }; ivApply(); }

// Zoom auf Faktor s2, sodass der Bildpunkt unter (mx,my) [Viewport-Koordinaten] stehen bleibt;
// (m1x,m1y) = neue Position dieses Punktes (beim Pinch wandert die Mitte mit).
function ivZoomAt(s2, mx, my, m1x = mx, m1y = my) {
  const z = imageViewerState.z;
  s2 = Math.min(IV_MAX_ZOOM, Math.max(1, s2));
  const cx = window.innerWidth / 2, cy = window.innerHeight / 2;
  const k = s2 / z.s;
  z.x = (m1x - cx) - k * (mx - cx - z.x);
  z.y = (m1y - cy) - k * (my - cy - z.y);
  z.s = s2;
  if (z.s <= 1.001) { z.s = 1; z.x = 0; z.y = 0; }
  ivApply();
}

function ivZoomBy(f) { ivZoomAt(imageViewerState.z.s * f, window.innerWidth / 2, window.innerHeight / 2); }

// 1:1 = ein Bildpixel pro (CSS-)Pixel; erneut = wieder einpassen.
function ivToggleActualSize() {
  const img = ivImg(), z = imageViewerState.z;
  if (!img || !img.naturalWidth) return;
  if (z.s > 1.001) { ivReset(); return; }
  const fit = img.offsetWidth || 1;
  ivZoomAt(Math.max(1.5, img.naturalWidth / fit), window.innerWidth / 2, window.innerHeight / 2);
}

function bindImageViewerGestures(el) {
  const ptrs = new Map();       // pointerId -> {x,y}
  let pinch = null;             // {d, mx, my}
  let drag = null;              // {x0,y0,t0,moved}
  let lastTap = { t: 0, x: 0, y: 0 };
  const onControl = (e) => !!e.target.closest(".iv-top, .iv-nav");
  const dist = () => { const [a, b] = [...ptrs.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  const mid = () => { const [a, b] = [...ptrs.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  // Klick auf den leeren Hintergrund schließt, Klick auf das Bild nicht. Wegen
  // setPointerCapture landet jeder Klick nach dem Ziehen mit target === el —
  // darum zählt nur, wo das pointerdown stattfand, und ein Ziehen schließt nie.
  let downOnBg = false, movedSinceDown = false;
  el.addEventListener("click", (e) => {
    if (e.target === el && downOnBg && !movedSinceDown) closeImageViewer();
    downOnBg = false;
  });

  // Natives Bild-Ziehen (Firefox/Safari) bricht sonst die Pointer-Ereignisse ab
  // (pointercancel) — dann ließe sich das Bild nicht verschieben.
  el.addEventListener("dragstart", (e) => e.preventDefault());
  el.addEventListener("selectstart", (e) => { if (!onControl(e)) e.preventDefault(); });

  el.addEventListener("pointerdown", (e) => {
    if (onControl(e)) return;
    if (e.pointerType === "mouse" && e.button === 0) e.preventDefault();
    downOnBg = e.target === el;
    movedSinceDown = false;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { el.setPointerCapture(e.pointerId); } catch {}
    if (ptrs.size === 2) { const m = mid(); pinch = { d: dist(), mx: m.x, my: m.y }; drag = null; }
    else if (ptrs.size === 1) drag = { x0: e.clientX, y0: e.clientY, px: e.clientX, py: e.clientY, t0: Date.now(), moved: false };
  });

  el.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size >= 2 && pinch) {
      const d = dist(), m = mid();
      ivZoomAt(imageViewerState.z.s * (d / pinch.d), pinch.mx, pinch.my, m.x, m.y);
      pinch = { d, mx: m.x, my: m.y };
    } else if (drag && ptrs.size === 1) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6) { drag.moved = true; movedSinceDown = true; }
      const z = imageViewerState.z;
      if (z.s > 1.001) {
        z.x += e.clientX - drag.px; z.y += e.clientY - drag.py;
        ivApply();
      }
      drag.px = e.clientX; drag.py = e.clientY;
    }
  });

  const end = (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    try { el.releasePointerCapture(e.pointerId); } catch {}
    if (ptrs.size < 2) pinch = null;
    if (!drag || ptrs.size > 0) return;
    const d = drag; drag = null;
    const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    const z = imageViewerState.z;
    if (e.type === "pointercancel") return;
    // Wischen blättert nur im eingepassten Zustand (sonst wird verschoben).
    if (z.s <= 1.001 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      stepImageViewer(dx < 0 ? 1 : -1);
      return;
    }
    // Doppeltipp (Touch/Stift): Zoom auf Tippstelle bzw. zurück. (Maus: dblclick-Event unten.)
    if (!d.moved && e.pointerType !== "mouse" && !e.target.closest(".iv-top, .iv-nav")) {
      const now = Date.now();
      if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        if (z.s > 1.001) ivReset(); else ivZoomAt(2.5, e.clientX, e.clientY);
        lastTap = { t: 0, x: 0, y: 0 };
      } else lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);

  el.addEventListener("dblclick", (e) => {
    if (onControl(e) || e.pointerType === "touch") return;
    if (imageViewerState.z.s > 1.001) ivReset(); else ivZoomAt(2.5, e.clientX, e.clientY);
  });

  // Mausrad / Trackpad-Pinch (ctrlKey) zoomt auf den Mauszeiger.
  el.addEventListener("wheel", (e) => {
    if (onControl(e)) return;
    e.preventDefault();
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    ivZoomAt(imageViewerState.z.s * f, e.clientX, e.clientY);
  }, { passive: false });
}

function imageViewerIsOpen() {
  return !!(imageViewerState.el && !imageViewerState.el.classList.contains("hidden"));
}

function showImageViewerAt(i) {
  const s = imageViewerState;
  if (!s.list.length) return;
  s.idx = (i + s.list.length) % s.list.length;
  const im = s.list[s.idx];
  const el = s.el;
  ivReset();
  el.querySelector(".iv-img").src = `/api/images/${im.id}/file`;
  el.querySelector(".iv-count").textContent = `${s.idx + 1} / ${s.list.length}`;
  el.querySelector(".iv-title").textContent = im.title;
  el.querySelector(".iv-orig").href = `/api/images/${im.id}/file`;
  // Nachbarn vorladen, damit das Blättern ohne Wartezeit klappt.
  for (const d of [1, -1]) {
    const n = s.list[(s.idx + d + s.list.length) % s.list.length];
    if (n && n.id !== im.id) new Image().src = `/api/images/${n.id}/file`;
  }
}

function stepImageViewer(d) { showImageViewerAt(imageViewerState.idx + d); }

function toggleImageSlideshow() {
  const s = imageViewerState;
  const btn = s.el.querySelector(".iv-play");
  if (s.timer) {
    clearInterval(s.timer);
    s.timer = null;
    btn.textContent = "▶";
  } else {
    s.timer = setInterval(() => stepImageViewer(1), 4000);
    btn.textContent = "⏸";
  }
}

function openImageViewer(list, idx) {
  const s = imageViewerState;
  s.list = list || [];
  ensureImageViewer().classList.remove("hidden");
  document.body.classList.add("iv-open");
  showImageViewerAt(idx || 0);
}

function closeImageViewer() {
  const s = imageViewerState;
  if (s.timer) { clearInterval(s.timer); s.timer = null; }
  if (!s.el) return;
  s.el.querySelector(".iv-play").textContent = "▶";
  s.el.querySelector(".iv-img").removeAttribute("src");
  ivReset();
  s.el.classList.add("hidden");
  document.body.classList.remove("iv-open");
}

document.addEventListener("keydown", (e) => {
  if (!imageViewerIsOpen()) return;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeImageViewer(); }
  else if (e.key === "ArrowRight") { e.preventDefault(); stepImageViewer(1); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); stepImageViewer(-1); }
  else if (e.key === " ") { e.preventDefault(); toggleImageSlideshow(); }
  else if (e.key === "+" || e.key === "=") { e.preventDefault(); ivZoomBy(1.5); }
  else if (e.key === "-") { e.preventDefault(); ivZoomBy(1 / 1.5); }
  else if (e.key === "0") { e.preventDefault(); ivReset(); }
}, true);
