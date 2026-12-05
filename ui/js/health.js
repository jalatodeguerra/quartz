// Vault health: a report of what is wrong or untidy in the vault, from the backend's vault.health. Sections:
// links that find no note (or a block that is not there), notes nothing links to and that link to nothing
// (Daily/ notes can be left out), files no note links or embeds (with Move to trash, after a confirmation),
// empty notes and note names two folders share (which makes short links between them ambiguous). Clicking a
// row opens the note (at the line of a broken link); "Create note" makes the note a broken link names. The
// report is made again after every action. Opened from the palette ("Vault health") and the ribbon.
import { state } from "./state.js";
import { request } from "./backend.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { openModal } from "./modal.js";
import { gotoNote } from "./links.js";
import { createNamed, doTrash } from "./fileops.js";

let includeDaily = false;

function size(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

const folderOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export function openHealth() {
  if (!state.vault) return;
  openModal("health", {}, (close) => {
    let data = null;
    let confirming = null; // the attachment whose Move to trash waits for a second click
    const summary = el("span.hl-summary", { id: "health-summary" }, "Looking over the vault…");
    const body = el("div.hl-body", { id: "health-body" });
    const dialog = el("div.dialog.health", { role: "dialog", "aria-label": "Vault health" },
      el("div.hl-head", {},
        el("div.hl-heading", {}, el("h2", {}, "Vault health"), summary),
        el("button.ic.ic-32", { type: "button", "aria-label": "Close vault health", title: "Close", onclick: close, html: icon("close", 14, "", 1.6) })),
      body);

    const open = (path, where = {}) => { close(); gotoNote(path, where); };

    function row(label, detail, actions, onOpen, extra = "") {
      return el("div.hl-item" + extra, {},
        el("button.hl-text", { type: "button", onclick: onOpen, title: "Open" }, el("span.hl-label", {}, label), detail ? el("span.hl-detail", {}, detail) : null),
        el("span.hl-actions", {}, ...actions));
    }
    const act = (text, onclick, cls = "") => el("button.hl-btn" + cls, { type: "button", onclick }, text);

    function section(id, title, count, desc, items, extra) {
      return el("section.hl-section", { "data-section": id },
        el("div.hl-section-head", {}, el("h3", {}, `${title} · ${count}`), extra || null),
        el("span.hl-desc", {}, desc),
        ...(items.length ? items : [el("span.hl-none", {}, "Nothing to fix.")]));
    }

    async function create(b) {
      try {
        const made = await createNamed(b.target);
        if (made) toast(`Created “${made.replace(/\.md$/i, "")}”.`, "info");
      } catch (e) {
        toast("Could not create the note: " + e.message);
      }
      load();
    }

    async function trash(a) {
      confirming = null;
      try {
        await doTrash(a.path);
      } catch (e) {
        toast("Could not move the file to the trash: " + e.message);
      }
      load();
    }

    function render() {
      const orphans = data.orphans.filter((o) => includeDaily || !o.daily);
      const counts = {
        broken: data.counts.broken,
        orphans: orphans.length + (data.counts.orphans - data.orphans.length),
        attachments: data.counts.attachments,
        empty: data.counts.empty,
        duplicates: data.counts.duplicates,
      };
      const total = Object.values(counts).reduce((a, n) => a + n, 0);
      summary.textContent = (total ? `${total} ${total === 1 ? "thing" : "things"} to look at` : "All clear") + ` · scanned ${data.notes} ${data.notes === 1 ? "note" : "notes"}`;
      const more = (shown, all) => (all > shown ? [el("span.hl-none", {}, `…and ${all - shown} more not listed.`)] : []);
      const scroll = body.scrollTop;
      body.replaceChildren(
        section("broken", "Broken links", counts.broken, "Links that point to a note, or to a paragraph of a note, that does not exist.",
          [...data.broken.map((b) => row(b.raw, `in ${b.name} · line ${b.line}${b.kind === "block" ? " · paragraph not found" : ""}`,
            [b.create ? act("Create note", () => create(b)) : act("Open", () => open(b.path, { line: b.line }))], () => open(b.path, { line: b.line }), ".broken")), ...more(data.broken.length, counts.broken)]),
        section("orphans", "Orphan notes", counts.orphans, "No other note links here, and this note links to no other note.",
          [...orphans.map((o) => row(o.name, o.path, [act("Open", () => open(o.path))], () => open(o.path))), ...more(data.orphans.length, data.counts.orphans)],
          el("label.hl-toggle", {}, el("input", { type: "checkbox", id: "health-daily", checked: includeDaily, onchange: (e) => { includeDaily = e.target.checked; render(); } }), "Include Daily notes")),
        section("attachments", "Unused attachments", counts.attachments, "Files that no note links or embeds.",
          [...data.attachments.map((a) => {
            const name = a.path.slice(a.path.lastIndexOf("/") + 1);
            const detail = [folderOf(a.path), size(a.size)].filter(Boolean).join(" · ");
            const actions = confirming === a.path
              ? [act("Cancel", () => { confirming = null; render(); }), act("Move to trash", () => trash(a), ".danger")]
              : [act("Move to trash", () => { confirming = a.path; render(); })];
            return row(name, detail, actions, () => open(a.path), confirming === a.path ? ".confirming" : "");
          }), ...more(data.attachments.length, counts.attachments)]),
        section("empty", "Empty notes", counts.empty, "Notes with nothing written in them.",
          [...data.empty.map((n) => row(n.name, n.path, [act("Open", () => open(n.path))], () => open(n.path))), ...more(data.empty.length, counts.empty)]),
        section("duplicates", "Duplicate note names", counts.duplicates, "The same name in different folders: a short [[link]] to it is ambiguous, so links need the folder.",
          [...data.duplicates.map((d) => el("div.hl-item.dup", {},
            el("span.hl-text", {}, el("span.hl-label", {}, `${d.name} · ${d.paths.length} notes`),
              ...d.paths.map((p) => el("span.hl-path", {}, el("button.hl-detail.link", { type: "button", title: "Open", onclick: () => open(p) }, p))))))]),
      );
      body.scrollTop = scroll;
    }

    async function load() {
      try {
        data = await request("vault.health", {});
      } catch (e) {
        summary.textContent = "The check failed: " + e.message;
        return;
      }
      render();
    }
    load();
    return dialog;
  });
}
