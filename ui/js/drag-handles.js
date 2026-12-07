// Drag handles: a grip in the margin of the block under the mouse. Drag it to move the block (a line shows where it will land),
// click it for a menu (delete, duplicate, move, turn into). The edits themselves are in blocks.js; this file is the pointer,
// the grip, the drop indicator and the keys. The "drag_handles" setting turns all of it off.
//
// Only the block under the mouse is ever looked at (the syntax tree is asked about one line), so the cost does not grow with the note.
import { ViewPlugin, Decoration, StateField, StateEffect, EditorView, Prec, keymap } from "../vendor/codemirror.js";
import { state as app, on } from "./state.js";
import { el } from "./dom.js";
import { openMenu } from "./menu.js";
import {
  blockAt, currentBlock, dropSlots, stepSlot, buildMove, deleteBlock, duplicateBlock, turnInto, TURN_INTO,
} from "./blocks.js";

const enabled = () => app.settings.drag_handles !== false;
const GRIP_W = 16;
const GRIP_H = 22;
const GRIP_GAP = 48; // from the left edge of the text; the fold arrow sits at 34..12
const DRAG_START = 4; // px the pointer must move before a click turns into a drag
const EDGE = 44; // px from the top or bottom of the editor where dragging scrolls
const DOTS = '<svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true"><circle cx="2.5" cy="2.5" r="1.3"/><circle cx="7.5" cy="2.5" r="1.3"/><circle cx="2.5" cy="7" r="1.3"/><circle cx="7.5" cy="7" r="1.3"/><circle cx="2.5" cy="11.5" r="1.3"/><circle cx="7.5" cy="11.5" r="1.3"/></svg>';

// The lines of the block being dragged are dimmed.
const setSource = StateEffect.define();
const sourceField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setSource)) continue;
      if (!e.value) { value = Decoration.none; continue; }
      const out = [];
      for (let n = e.value.first; n <= e.value.last && n <= tr.state.doc.lines; n++) out.push(Decoration.line({ class: "cm-drag-source" }).range(tr.state.doc.line(n).from));
      value = Decoration.set(out);
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

class Handles {
  constructor(view) {
    this.view = view;
    this.grip = el("button.drag-grip", { type: "button", tabindex: "-1", "aria-label": "Drag to move this block, click for options", title: "Drag to move, click for options", html: DOTS });
    this.line = el("div.drag-indicator");
    this.ghost = el("div.drag-ghost");
    this.grip.hidden = true;
    this.line.hidden = true;
    view.scrollDOM.append(this.grip, this.line);
    this.block = null;
    this.typing = false;
    this.last = { x: -1, y: -1 };
    this.drag = null;
    this.onMove = (e) => this.move(e);
    this.onLeave = (e) => { if (!this.drag && !this.grip.contains(e.relatedTarget)) this.hide(); };
    this.onKey = (e) => {
      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
      this.typing = true;
      this.hide();
    };
    this.onScroll = () => { if (!this.drag) this.hide(); };
    view.dom.addEventListener("mousemove", this.onMove);
    view.dom.addEventListener("mouseleave", this.onLeave);
    view.contentDOM.addEventListener("keydown", this.onKey);
    view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
    this.grip.addEventListener("mousedown", (e) => this.press(e));
    this.off = on("settings", () => { if (!enabled()) { this.cancel(); this.hide(); } });
  }

  update(u) {
    if (u.docChanged || u.viewportChanged) { if (!this.drag) this.hide(); }
  }

  destroy() {
    this.cancel();
    this.view.dom.removeEventListener("mousemove", this.onMove);
    this.view.dom.removeEventListener("mouseleave", this.onLeave);
    this.view.contentDOM.removeEventListener("keydown", this.onKey);
    this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
    this.off();
    this.grip.remove();
    this.line.remove();
  }

  hide() {
    this.grip.hidden = true;
    this.block = null;
  }

  /** Where the left edge of the text is, in the coordinates of the scroller (which the grip and the line live in). */
  geometry() {
    const v = this.view;
    const s = v.scrollDOM.getBoundingClientRect();
    const c = v.contentDOM.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(v.contentDOM).paddingLeft) || 0;
    const padR = parseFloat(getComputedStyle(v.contentDOM).paddingRight) || 0;
    return { s, textLeft: c.left + pad, textRight: c.right - padR };
  }

  /** The top, bottom and height of a line, in client coordinates (measured on the page when the line is drawn: margins on lines are not in the editor's heights). */
  lineBox(n) {
    const v = this.view;
    const doc = v.state.doc;
    const from = doc.line(clamp(n, 1, doc.lines)).from;
    if (from >= v.viewport.from && from <= v.viewport.to) {
      const at = v.domAtPos(from).node;
      const line = (at.nodeType === 1 ? at : at.parentElement)?.closest(".cm-line");
      if (line) {
        const r = line.getBoundingClientRect();
        if (r.height) return { top: r.top, bottom: r.bottom, height: r.height };
      }
    }
    const b = v.lineBlockAt(from);
    return { top: v.documentTop + b.top, bottom: v.documentTop + b.bottom, height: b.height };
  }

  show(block) {
    const g = this.geometry();
    const box = this.lineBox(block.first);
    const h = Math.min(box.height, this.view.defaultLineHeight * 1.5);
    const top = box.top + Math.max(0, (h - GRIP_H) / 2);
    this.block = block;
    this.grip.hidden = false;
    this.grip.style.top = `${top - g.s.top + this.view.scrollDOM.scrollTop}px`;
    this.grip.style.left = `${g.textLeft - GRIP_GAP - g.s.left + this.view.scrollDOM.scrollLeft}px`;
  }

  move(e) {
    if (this.drag) return;
    if (!enabled()) return this.hide();
    if (e.target instanceof Node && this.grip.contains(e.target)) return;
    if (e.buttons) return this.hide(); // selecting text
    const moved = Math.abs(e.clientX - this.last.x) + Math.abs(e.clientY - this.last.y) > 1;
    this.last = { x: e.clientX, y: e.clientY };
    if (this.typing) {
      if (!moved) return; // the key press itself is not a reason to show the grip again
      this.typing = false;
    }
    if (e.target instanceof Element && e.target.closest(".cm-tooltip, .cm-backlinks, .cm-panels")) return this.hide();
    const g = this.geometry();
    if (e.clientX > g.textRight + 30 || e.clientY < g.s.top || e.clientY > g.s.bottom) return this.hide();
    const pos = this.view.posAtCoords({ x: clamp(e.clientX, g.textLeft + 2, g.textRight - 2), y: e.clientY }, false);
    if (pos === null || pos === undefined) return this.hide();
    const block = blockAt(this.view.state, this.view.state.doc.lineAt(pos).number);
    if (!block) return this.hide();
    if (this.block && this.block.first === block.first && this.block.last === block.last && !this.grip.hidden) return;
    this.show(block);
  }

  // ---- pressing the grip: a click opens the menu, a drag moves the block ---------------------------------------

  press(e) {
    if (e.button !== 0 || !this.block) return;
    e.preventDefault();
    const block = this.block;
    const start = { x: e.clientX, y: e.clientY };
    const state = { block, start, active: false, slot: null, x: e.clientX, y: e.clientY, raf: 0 };
    this.drag = state;
    const onMove = (ev) => {
      state.x = ev.clientX;
      state.y = ev.clientY;
      if (!state.active && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) >= DRAG_START) this.begin(state);
      if (state.active) this.track(state);
    };
    const onUp = (ev) => {
      state.x = ev.clientX;
      state.y = ev.clientY;
      const wasActive = state.active;
      const slot = state.slot;
      this.cancel();
      if (!wasActive) this.click(block);
      else if (slot) this.drop(block, slot);
    };
    const onKey = (ev) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      this.cancel();
    };
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("keydown", onKey, true);
    state.cleanup = () => {
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("mouseup", onUp, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }

  begin(state) {
    state.active = true;
    document.body.classList.add("dragging-block");
    const first = this.view.state.doc.line(state.block.first).text.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|^[ \t]*#{1,6}[ \t]+|^[ \t]*>[ \t]?/, "").trim();
    this.ghost.textContent = (first || "…").slice(0, 48);
    document.body.append(this.ghost);
    this.view.dispatch({ effects: setSource.of(state.block) });
    const tick = () => {
      if (this.drag !== state) return;
      const s = this.view.scrollDOM.getBoundingClientRect();
      let dy = 0;
      if (state.y < s.top + EDGE) dy = -Math.ceil((s.top + EDGE - state.y) / 3);
      else if (state.y > s.bottom - EDGE) dy = Math.ceil((state.y - (s.bottom - EDGE)) / 3);
      if (dy) {
        this.view.scrollDOM.scrollTop += dy;
        this.track(state);
      }
      state.raf = requestAnimationFrame(tick);
    };
    state.raf = requestAnimationFrame(tick);
  }

  /** Puts the ghost under the pointer and the line at the slot nearest to it. */
  track(state) {
    this.ghost.style.transform = `translate(${state.x + 14}px, ${state.y + 10}px)`;
    const v = this.view;
    const g = this.geometry();
    const doc = v.state.doc;
    const pos = v.posAtCoords({ x: clamp(state.x, g.textLeft + 2, g.textRight - 2), y: clamp(state.y, g.s.top + 1, g.s.bottom - 1) }, false);
    state.slot = null;
    this.line.hidden = true;
    if (pos === null || pos === undefined) return;
    const slots = dropSlots(v.state, state.block, doc.lineAt(pos).number);
    let best = null;
    for (const slot of slots) {
      const pt = this.slotPoint(slot, g);
      const score = Math.abs(pt.y - state.y) + Math.abs(pt.x - state.x) * 0.02;
      if (!best || score < best.score) best = { slot, pt, score };
    }
    if (!best) return;
    state.slot = best.slot;
    this.line.hidden = false;
    this.line.style.top = `${best.pt.y - g.s.top + v.scrollDOM.scrollTop - 1}px`;
    this.line.style.left = `${best.pt.x - g.s.left + v.scrollDOM.scrollLeft - 3}px`;
    this.line.style.width = `${Math.max(40, g.textRight - best.pt.x + 3)}px`;
  }

  /** Where a slot is on screen: the y of the boundary between lines, the x of the level. */
  slotPoint(slot, g) {
    const n = this.view.state.doc.lines;
    const edgeY = (N) => {
      if (N <= 1) return this.lineBox(1).top;
      if (N > n) return this.lineBox(n).bottom;
      return (this.lineBox(N - 1).bottom + this.lineBox(N).top) / 2;
    };
    let x = g.textLeft;
    if (slot.level && slot.markerPos !== undefined) {
      const c = this.view.coordsAtPos(slot.markerPos);
      if (c) x = c.left;
      else x = g.textLeft + slot.level.indent.length * this.view.defaultCharacterWidth;
    }
    return { x, y: edgeY(slot.N) };
  }

  drop(block, slot) {
    if (!enabled()) return;
    const specs = buildMove(this.view.state, block, slot);
    if (specs) this.view.dispatch(...specs);
  }

  cancel() {
    const state = this.drag;
    if (!state) return;
    this.drag = null;
    state.cleanup();
    cancelAnimationFrame(state.raf);
    if (state.active) {
      document.body.classList.remove("dragging-block");
      this.ghost.remove();
      this.line.hidden = true;
      try { this.view.dispatch({ effects: setSource.of(null) }); } catch (e) { /* the view is gone */ }
    }
  }

  click(block) {
    const v = this.view;
    v.dispatch({ selection: { anchor: block.from, head: block.to } });
    const r = this.grip.getBoundingClientRect();
    openBlockMenu(v, block, r.left, r.bottom + 4);
  }
}

/** The grip's menu: delete, duplicate, move, and what to turn the block into. */
export function openBlockMenu(view, block, x, y) {
  const at = () => currentBlock(view.state) || blockAt(view.state, block.first);
  const run = (make) => () => {
    const b = at();
    const specs = b && make(view.state, b);
    if (specs) view.dispatch(...specs);
    view.focus();
  };
  const step = (dir) => run((st, b) => { const slot = stepSlot(st, b, dir); return slot && buildMove(st, b, slot); });
  const can = (dir) => !!stepSlot(view.state, block, dir);
  openMenu(x, y, [
    { label: "Delete", danger: true, run: run(deleteBlock) },
    { label: "Duplicate", run: run(duplicateBlock) },
    { label: "Move up", keys: "Alt+Shift+↑", disabled: !can(-1), run: step(-1) },
    { label: "Move down", keys: "Alt+Shift+↓", disabled: !can(1), run: step(1) },
    { sep: true },
    ...TURN_INTO.map((t) => ({ label: "Turn into " + t.label, run: run((st, b) => turnInto(st, b, t.id)) })),
  ], { label: "Block" });
}

/** Moves the block at the cursor one place up (-1) or down (1); false when there is nothing to move (or the setting is off). */
export function moveBlock(view, dir) {
  if (!enabled() || !view) return false;
  const block = currentBlock(view.state);
  if (!block) return false;
  const slot = stepSlot(view.state, block, dir);
  const specs = slot && buildMove(view.state, block, slot);
  if (!specs) return true; // at the end: the key is still ours (it must not copy the line)
  view.dispatch(...specs);
  return true;
}

export const dragHandles = [
  sourceField,
  ViewPlugin.fromClass(Handles),
  Prec.high(keymap.of([
    { key: "Shift-Alt-ArrowUp", run: (v) => moveBlock(v, -1) },
    { key: "Shift-Alt-ArrowDown", run: (v) => moveBlock(v, 1) },
  ])),
];
