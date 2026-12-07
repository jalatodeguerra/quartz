// Sliders show the filled part of their track in the accent colour: CSS can't read a range's value,
// so `--fill` is kept in step with it here, for every slider on the page, now and later.

const fill = (input) => {
  const min = Number(input.min || 0), max = Number(input.max || 100), v = Number(input.value);
  const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
  input.style.setProperty("--fill", `${Math.max(0, Math.min(100, pct))}%`);
};

const scan = (root) => {
  if (root.matches?.('input[type="range"]')) fill(root);
  root.querySelectorAll?.('input[type="range"]').forEach(fill);
};

export function initControls(doc = document) {
  const onInput = (e) => { if (e.target instanceof HTMLInputElement && e.target.type === "range") fill(e.target); };
  doc.addEventListener("input", onInput, true);
  doc.addEventListener("change", onInput, true);
  scan(doc.body);
  new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
  }).observe(doc.body, { childList: true, subtree: true });
  // A value set from code fires no event: look again when the pointer comes near a slider.
  doc.addEventListener("pointerover", (e) => { if (e.target instanceof HTMLInputElement && e.target.type === "range") fill(e.target); }, true);
}

/** For code that sets a slider's value: keeps its filled track right. */
export const syncRange = fill;
