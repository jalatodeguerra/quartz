// One modal at a time. Closes on Esc and on a click outside the dialog.
import { el } from "./dom.js";

let current = null;

export function isModalOpen() {
  return current !== null;
}

export function modalName() {
  return current ? current.name : null;
}

/**
 * openModal("settings", { top: false }, (close) => dialogElement) -> close()
 * `build` returns the dialog node, which is placed inside the dimmed overlay.
 */
export function openModal(name, { top = false } = {}, build) {
  closeModal();
  const previousFocus = document.activeElement;
  const overlay = el("div.overlay" + (top ? ".top" : ""));
  let pressedOnOverlay = false;
  overlay.addEventListener("mousedown", (e) => { pressedOnOverlay = e.target === overlay; });
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay && pressedOnOverlay) close();
  });
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);
  function close() {
    if (current && current.overlay !== overlay) return;
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    current = null;
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
  overlay.append(build(close));
  document.getElementById("modal-root").append(overlay);
  current = { name, overlay, close };
  const auto = overlay.querySelector("[data-autofocus]");
  if (auto) auto.focus();
  return close;
}

export function closeModal() {
  if (current) current.close();
}
