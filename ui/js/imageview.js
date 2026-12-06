// Image viewer: an image file opened in its tab. The picture is centred on a neutral checkerboard and fits the
// pane; a click (or the footer button) switches between "fit" and 100 %, Ctrl+wheel and + / - / 0 zoom, and
// dragging pans when the picture is larger than the pane. The footer names the file and shows its pixel size and,
// when the tree knows it, its size on disk. The picture is read again when the vault tree changes or the window
// gets the focus back (the backend only pushes note.changed for notes, so that is how a changed file shows up).
import { vaultUrl } from "./backend.js";
import { state, on } from "./state.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";

const MIN = 0.05;
const MAX = 32;
const STEP = 1.25;

/** One image viewer inside `container` (every pane of the split view has its own). Returns { show(path), hide(), destroy() }. */
export function createImageView(container) {
  let host = null;
  let stage, img, foot, nameEl, dimsEl, sizeEl, zoomEl, toggleBtn, errEl;
  let path = null;
  let mode = "fit"; // "fit" or a number (1 = 100 %)
  let reloads = 0;
  let drag = null;
  let dragged = false;
  let destroy = () => {};

  host = container;
  img = el("img.iv-img", { alt: "", draggable: "false" });
  errEl = el("div.iv-err", { hidden: true });
  stage = el("div.iv-stage", { tabindex: "0", "aria-label": "Image" }, img, errEl);
  nameEl = el("span.iv-name");
  dimsEl = el("span.iv-dims");
  sizeEl = el("span.iv-size");
  zoomEl = el("span.iv-zoom", { "aria-live": "off" });
  toggleBtn = el("button.iv-btn.iv-toggle", { type: "button", onclick: () => toggle(), title: "Switch between fit and 100%" });
  foot = el("div.iv-foot", {},
    nameEl, dimsEl, sizeEl,
    el("span.iv-spacer"),
    el("button.iv-btn", { type: "button", title: "Zoom out (-)", "aria-label": "Zoom out", html: icon("minus", 14), onclick: () => zoomBy(1 / STEP) }),
    zoomEl,
    el("button.iv-btn", { type: "button", title: "Zoom in (+)", "aria-label": "Zoom in", html: icon("plus", 14), onclick: () => zoomBy(STEP) }),
    toggleBtn);
  host.replaceChildren(stage, foot);
  img.addEventListener("load", () => { renderInfo(); apply(); });
  img.addEventListener("error", () => { errEl.hidden = false; errEl.textContent = "Can't load this image."; img.hidden = true; });
  stage.addEventListener("click", (e) => { if (dragged) { dragged = false; return; } if (e.target === img || e.target === stage) toggle(); });
  stage.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? STEP : 1 / STEP, e.clientX, e.clientY);
  }, { passive: false });
  stage.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") zoomBy(STEP);
    else if (e.key === "-" || e.key === "_") zoomBy(1 / STEP);
    else if (e.key === "0") { mode = "fit"; apply(); }
    else if (e.key === "1") { mode = 1; apply(); }
    else return;
    e.preventDefault();
  });
  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !canPan()) return;
    drag = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
    dragged = false;
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("grabbing");
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragged = true;
    stage.scrollLeft = drag.left - dx;
    stage.scrollTop = drag.top - dy;
  });
  const end = () => { drag = null; stage.classList.remove("grabbing"); };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  const offTree = on("tree", () => { if (path && !host.hidden) reload(); });
  const onFocus = () => { if (path && !host.hidden) reload(); };
  window.addEventListener("focus", onFocus);
  const ro = new ResizeObserver(() => { if (mode === "fit" && path) apply(); });
  ro.observe(stage);
  destroy = () => { offTree(); window.removeEventListener("focus", onFocus); ro.disconnect(); };

  function natural() {
    return { w: img.naturalWidth || 300, h: img.naturalHeight || 150 };
  }

  function fitScale() {
    const { w, h } = natural();
    const aw = Math.max(1, stage.clientWidth - 48);
    const ah = Math.max(1, stage.clientHeight - 48);
    return Math.min(1, aw / w, ah / h);
  }

  function scale() {
    return mode === "fit" ? fitScale() : mode;
  }

  function canPan() {
    return stage.scrollWidth > stage.clientWidth + 1 || stage.scrollHeight > stage.clientHeight + 1;
  }

  function apply() {
    if (!img.src) return;
    const { w, h } = natural();
    const s = scale();
    img.style.width = Math.max(1, Math.round(w * s)) + "px";
    img.style.height = Math.max(1, Math.round(h * s)) + "px";
    zoomEl.textContent = Math.round(s * 100) + "%";
    toggleBtn.textContent = mode === "fit" ? "100%" : "Fit";
    stage.classList.toggle("pan", canPan());
  }

  function toggle() {
    mode = mode === "fit" ? 1 : "fit";
    apply();
    if (mode === 1) { stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2; stage.scrollTop = (stage.scrollHeight - stage.clientHeight) / 2; }
  }

  function zoomBy(factor, cx, cy) {
    const before = scale();
    const next = Math.min(MAX, Math.max(MIN, before * factor));
    const rect = stage.getBoundingClientRect();
    const px = (cx === undefined ? rect.left + stage.clientWidth / 2 : cx) - rect.left;
    const py = (cy === undefined ? rect.top + stage.clientHeight / 2 : cy) - rect.top;
    const fx = (stage.scrollLeft + px) / Math.max(1, stage.scrollWidth);
    const fy = (stage.scrollTop + py) / Math.max(1, stage.scrollHeight);
    mode = Math.abs(next - 1) < 0.001 ? 1 : next;
    apply();
    stage.scrollLeft = fx * stage.scrollWidth - px;
    stage.scrollTop = fy * stage.scrollHeight - py;
  }

  function formatBytes(n) {
    if (!Number.isFinite(n)) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  function renderInfo() {
    const node = state.files.get(path);
    nameEl.textContent = path ? path.split("/").pop() : "";
    dimsEl.textContent = img.naturalWidth ? img.naturalWidth + " × " + img.naturalHeight + " px" : "";
    const size = node && typeof node.size === "number" ? formatBytes(node.size) : "";
    sizeEl.textContent = size;
    sizeEl.hidden = !size;
  }

  function load() {
    errEl.hidden = true;
    img.hidden = false;
    img.src = vaultUrl(path) + (reloads ? "?v=" + reloads : "");
  }

  function reload() {
    reloads++;
    load();
  }

  /** Shows `rel` (a vault path); the same file again keeps the zoom. */
  function showImage(rel) {
    if (path !== rel) {
      path = rel;
      mode = "fit";
      img.removeAttribute("src");
      img.style.width = img.style.height = "";
      dimsEl.textContent = "";
      zoomEl.textContent = "";
      renderInfo();
      load();
    }
    stage.scrollLeft = stage.scrollTop = 0;
  }

  function hideImage() {
    path = null;
  }

  return { show: showImage, hide: hideImage, destroy: () => destroy() };
}
