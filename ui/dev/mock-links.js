// The link index of the mock backend: the same rules as links.colibri (what is a link, how a target is
// resolved, how links are rewritten after a rename or move), recomputed from the mock's files on every
// question because the mock vault is tiny. Offsets are in UTF-16 units here (bytes in Colibri); only
// this file looks at them.

const FILE_EXTS = new Set("png jpg jpeg gif webp avif bmp svg ico pdf mp3 wav ogg m4a mp4 webm mov mkv zip txt csv json base canvas".split(" "));
const MAX_CONTEXT = 160;

const isMd = (p) => /\.md$/i.test(p);
const noMd = (p) => (isMd(p) ? p.slice(0, -3) : p);
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const fileOf = (p) => p.slice(p.lastIndexOf("/") + 1);
const joinRel = (d, n) => (d ? d + "/" + n : n);

function normalize(p) {
  const out = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.join("/");
}

function codeSpans(s) {
  const spans = [];
  const re = /`+/g;
  let m;
  const runs = [];
  while ((m = re.exec(s))) runs.push({ at: m.index, len: m[0].length });
  for (let i = 0; i < runs.length; i++) {
    const close = runs.findIndex((r, j) => j > i && r.len === runs[i].len);
    if (close < 0) continue;
    spans.push([runs[i].at, runs[close].at + runs[close].len]);
    i = close;
  }
  return spans;
}

function context(s, start, end) {
  const t = s.trim();
  if (t.length <= MAX_CONTEXT) return t;
  const lead = s.length - s.trimStart().length;
  const cs = start - lead;
  let from = Math.max(0, cs - 40);
  if (cs + (end - start) > from + MAX_CONTEXT) from = Math.min(cs, Math.max(0, cs + (end - start) - MAX_CONTEXT));
  const to = Math.min(t.length, from + MAX_CONTEXT);
  return (from > 0 ? "…" : "") + t.slice(from, to) + (to < t.length ? "…" : "");
}

function fenceOf(line) {
  let t = line.trimStart();
  while (t.startsWith(">")) t = t.slice(1).trimStart();
  const m = /^(`{3,}|~{3,})(.*)$/.exec(t);
  if (!m) return null;
  if (m[1][0] === "`" && m[2].includes("`")) return null;
  return { mark: m[1][0], len: m[1].length, rest: m[2] };
}

function plainHeading(t) {
  return t.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_~]/g, "").trim();
}

function link(kind, embed, target, heading, alias, line, tstart, tend, s, start, end) {
  return {
    kind, embed, target, heading, alias, line, tstart, tend,
    key: target === "" ? "" : noMd(fileOf(target)).toLowerCase(),
    ctx: context(s, start, end), raw: s.slice(start, end), written: s.slice(tstart, tend),
  };
}

/** The links and headings of a note's text. */
export function parse(text) {
  const links = [];
  const headings = [];
  const blocks = [];
  const files = [];
  let fence = null;
  text.split("\n").forEach((s, i) => {
    const line = i + 1;
    if (fence) {
      const f = fenceOf(s);
      if (f && f.mark === fence.mark && f.len >= fence.len && f.rest.trim() === "") fence = null;
      return;
    }
    const f = fenceOf(s);
    if (f) { fence = f; return; }
    const h = /^( {0,3})(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(s);
    if (h) headings.push({ level: h[2].length, text: plainHeading((h[3] || "").replace(/[ \t]+#+$/, "").replace(/^#+$/, "")), line });
    else if (s.includes("^")) {
      const id = blockIdIn(s);
      if (id) blocks.push({ id, line });
    }
    if (!s.includes("[[") && !s.includes("](")) return;
    const spans = codeSpans(s);
    const inCode = (p) => spans.some(([a, b]) => p >= a && p < b);
    const re = /(!?)\[\[([^\[\]]+)\]\]|(!?)\[([^\[\]]*)\]\((<[^>]*>|[^)\s]*)(?:\s+"[^"]*")?\)/g;
    let m;
    while ((m = re.exec(s))) {
      if (inCode(m.index)) continue;
      const start = m.index;
      const end = start + m[0].length;
      if (m[2] !== undefined) {
        const inner = m[2];
        const base = start + m[1].length + 2;
        let tpart = inner;
        let alias = "";
        const bar = inner.indexOf("|");
        if (bar >= 0) { alias = inner.slice(bar + 1).trim(); tpart = inner.slice(0, bar).replace(/\\$/, ""); }
        let page = tpart;
        let heading = "";
        const hash = tpart.indexOf("#");
        if (hash >= 0) { heading = tpart.slice(hash + 1).trim(); page = tpart.slice(0, hash); }
        const trimmed = page.trim();
        if (trimmed === "" && heading === "") continue;
        if (/\.([a-z0-9]+)$/i.exec(fileOf(trimmed)) && FILE_EXTS.has(RegExp.$1.toLowerCase())) { files.push({ target: trimmed, kind: "wiki", line }); continue; }
        const tstart = base + (page.length - page.trimStart().length);
        links.push(link("wiki", m[1] === "!", trimmed, heading, alias, line, tstart, tstart + trimmed.length, s, start, end));
      } else {
        let raw = m[5];
        let rawAt = start + m[3].length + 1 + m[4].length + 2;
        if (raw.startsWith("<")) { raw = raw.slice(1, -1); rawAt += 1; }
        const hash = raw.indexOf("#");
        const rawPath = hash >= 0 ? raw.slice(0, hash) : raw;
        let decoded = rawPath;
        try { decoded = decodeURIComponent(rawPath); } catch (e) { /* as written */ }
        if (!decoded || /^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith("//")) continue;
        if (!isMd(decoded)) { files.push({ target: decoded, kind: "md", line }); continue; }
        let heading = hash >= 0 ? raw.slice(hash + 1) : "";
        try { heading = decodeURIComponent(heading); } catch (e) { /* as written */ }
        links.push(link("md", m[3] === "!", decoded, heading, m[4], line, rawAt, rawAt + rawPath.length, s, start, end));
      }
    }
  });
  return { links, headings, blocks, files };
}

/** The index over `files` (a Map of path -> { text }): only the .md notes. */
export function build(files) {
  const idx = { notes: new Map(), byName: new Map(), byLpath: new Map(), recent: [] };
  for (const [path, f] of files) {
    if (!isMd(path) || f.text == null) continue;
    const { links, headings, blocks, files: refs } = parse(f.text);
    const name = noMd(fileOf(path));
    idx.notes.set(path, { path, name, key: name.toLowerCase(), lpath: noMd(path).toLowerCase(), links, headings, blocks, files: refs });
    idx.byLpath.set(path.toLowerCase(), path);
    const k = name.toLowerCase();
    if (!idx.byName.has(k)) idx.byName.set(k, []);
    idx.byName.get(k).push(path);
  }
  for (const note of idx.notes.values()) for (const l of note.links) l.resolved = resolveLink(idx, l, note.path);
  return idx;
}

function better(a, b, dir) {
  const ah = dirOf(a) === dir;
  const bh = dirOf(b) === dir;
  if (ah !== bh) return ah ? a : b;
  const da = a.split("/").length;
  const db = b.split("/").length;
  if (da !== db) return da < db ? a : b;
  if (a.length !== b.length) return a.length < b.length ? a : b;
  return a < b ? a : b;
}

export function resolveTarget(idx, target, from) {
  let t = target.trim();
  if (t.startsWith("/")) t = t.slice(1);
  t = noMd(t);
  if (t === "") return from;
  const lower = t.toLowerCase();
  if (lower.includes("/")) {
    if (idx.byLpath.has(lower + ".md")) return idx.byLpath.get(lower + ".md");
    let found = "";
    for (const p of idx.byName.get(fileOf(lower)) || []) {
      if (idx.notes.get(p).lpath.endsWith("/" + lower)) found = found ? better(found, p, "") : p;
    }
    return found;
  }
  const cands = idx.byName.get(lower) || [];
  if (!cands.length) return "";
  return cands.reduce((best, c) => better(best, c, dirOf(from)));
}

function resolveLink(idx, l, from) {
  if (l.kind === "md") {
    const rel = normalize(l.target.startsWith("/") ? l.target : joinRel(dirOf(from), l.target));
    return rel === null ? "" : idx.byLpath.get(rel.toLowerCase()) || "";
  }
  return resolveTarget(idx, l.target, from);
}

export function splitTarget(text) {
  let t = text;
  const bar = t.indexOf("|");
  if (bar >= 0) t = t.slice(0, bar);
  const hash = t.indexOf("#");
  return hash >= 0 ? [t.slice(0, hash).trim(), t.slice(hash + 1).trim()] : [t.trim(), ""];
}

export function resolve(idx, target, from) {
  return resolveTarget(idx, splitTarget(target)[0], from);
}

function incoming(idx, path) {
  const out = [];
  for (const note of idx.notes.values()) {
    if (note.path !== path && note.links.some((l) => l.resolved === path)) out.push(note);
  }
  return out;
}

export function backlinks(idx, path) {
  const back = incoming(idx, path)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.path < b.path ? -1 : 1))
    .map((n) => {
      const mine = n.links.filter((l) => l.resolved === path);
      return { path: n.path, name: n.name, count: mine.length, contexts: mine.slice(0, 20).map((l) => ({ line: l.line, text: l.ctx, link: l.raw })) };
    });
  const outgoing = [];
  const note = idx.notes.get(path);
  if (note) {
    const seen = new Map();
    for (const l of note.links) {
      if (l.resolved === path) continue;
      const k = l.resolved ? "p:" + l.resolved : "u:" + l.kind + ":" + l.target.toLowerCase();
      if (seen.has(k)) seen.get(k).count++;
      else { const o = { target: l.target, path: l.resolved || null, count: 1 }; seen.set(k, o); outgoing.push(o); }
    }
  }
  return { backlinks: back, outgoing };
}

export function headingsOf(idx, path) {
  const n = idx.notes.get(path);
  return n ? n.headings.map((h) => ({ ...h })) : [];
}

function countSuffix(idx, suffix) {
  let n = 0;
  for (const p of idx.byName.get(noMd(fileOf(suffix))) || []) {
    const lp = idx.notes.get(p).lpath;
    if (lp === suffix || lp.endsWith("/" + suffix)) n++;
  }
  return n;
}

export function shortestLink(idx, path) {
  const name = noMd(fileOf(path));
  if ((idx.byName.get(name.toLowerCase()) || []).length <= 1) return name;
  const parts = noMd(path).split("/");
  for (let k = 2; k < parts.length; k++) {
    const cand = parts.slice(-k).join("/");
    if (countSuffix(idx, cand.toLowerCase()) === 1) return cand;
  }
  return noMd(path);
}

function fuzzy(q, s) {
  let qi = 0, score = 0, prev = -2, first = -1, last = 0, before = " ";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (qi < q.length && c === q[qi]) {
      score += 1;
      if (i === prev + 1) score += 3;
      if (i === 0 || !/[\p{L}\p{N}]/u.test(before)) score += 2;
      if (first < 0) first = i;
      last = i; prev = i; qi++;
    }
    before = c;
  }
  return qi < q.length ? -1 : score - (last - first) * 0.1;
}

export function complete(idx, query, from, recent) {
  const q = query.trim().toLowerCase();
  const hits = [];
  for (const [p, note] of idx.notes) {
    let score = 0;
    if (q) {
      const m = fuzzy(q, note.key);
      if (m >= 0) {
        score = m + 10;
        if (note.key === q) score += 20; else if (note.key.startsWith(q)) score += 6; else if (note.key.includes(q)) score += 3;
      } else {
        const pm = fuzzy(q, note.lpath);
        if (pm < 0) continue;
        score = pm;
      }
    }
    const r = recent.indexOf(p);
    if (r >= 0) score += (50 - r) * 0.3;
    score += Math.min(incoming(idx, p).length, 20) * 0.25;
    if (dirOf(p) === dirOf(from)) score += 0.1;
    hits.push({ path: p, name: note.name, folder: dirOf(p), score, link: "" });
  }
  hits.sort((a, b) => b.score - a.score || (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : a.path < b.path ? -1 : 1));
  return hits.slice(0, 30).map((h) => ({ ...h, link: shortestLink(idx, h.path) }));
}

function relativePath(from, to) {
  const a = dirOf(from) ? dirOf(from).split("/") : [];
  const b = to.split("/");
  let c = 0;
  while (c < a.length && c < b.length - 1 && a[c] === b[c]) c++;
  return [...a.slice(c).map(() => ".."), ...b.slice(c)].join("/");
}

const encodeMd = (p) => encodeURI(p).replace(/#/g, "%23").replace(/\(/g, "%28").replace(/\)/g, "%29");

/** Notes to read for applyMoves: the moved ones and everyone linking to them (old paths). */
export function rewriteSources(idx, moves) {
  const out = new Set();
  for (const [from] of moves) {
    out.add(from);
    for (const n of incoming(idx, from)) out.add(n.path);
  }
  return [...out];
}

/**
 * `old` is the index before the move, `now` the one after it. `texts` maps old paths to the texts of the
 * sources. Returns [{ oldPath, path, text }] for the notes that changed.
 */
export function applyMoves(old, now, moves, texts) {
  const map = new Map(moves);
  const edits = new Map();
  for (const [src, text] of Object.entries(texts)) {
    const newSrc = map.get(src) || src;
    for (const l of parse(text).links) {
      const target = resolveLink(old, l, src);
      if (!target || l.target === "") continue;
      const to = map.get(target) || target;
      if (to === target && !(l.kind === "md" && newSrc !== src)) continue;
      let rep;
      if (l.kind === "md") {
        const rel = l.target.startsWith("/") ? "/" + to : relativePath(newSrc, to);
        rep = l.raw.includes("](<") ? rel : encodeMd(rel);
      } else {
        rep = noMd(l.target).includes("/") ? noMd(to) : shortestLink(now, to);
        if (isMd(l.target)) rep += ".md";
      }
      if (rep === l.written) continue;
      if (!edits.has(src)) edits.set(src, []);
      edits.get(src).push({ line: l.line, start: l.tstart, end: l.tend, rep });
    }
  }
  const out = [];
  for (const [src, list] of edits) {
    const lines = texts[src].split("\n");
    list.sort((a, b) => b.line - a.line || b.start - a.start);
    for (const e of list) lines[e.line - 1] = lines[e.line - 1].slice(0, e.start) + e.rep + lines[e.line - 1].slice(e.end);
    out.push({ oldPath: src, path: map.get(src) || src, text: lines.join("\n") });
  }
  return out;
}

// ---- block ids -----------------------------------------------------------------------------------------

const isIdChar = (c) => /[\p{L}\p{N}-]/u.test(c);

/** The block id at the end of a line, or "". */
export function blockIdIn(line) {
  const t = line.trimEnd();
  const at = t.lastIndexOf("^");
  if (at < 0) return "";
  const id = t.slice(at + 1);
  if (!id || ![...id].every(isIdChar)) return "";
  if (at > 0 && t[at - 1] !== " " && t[at - 1] !== "\t") return "";
  return id;
}

export function blockOf(l) {
  return l.heading.startsWith("^") ? l.heading.slice(1) : "";
}

export function hasBlock(idx, path, id) {
  const n = idx.notes.get(path);
  return !!n && n.blocks.some((b) => b.id === id);
}

const isListLine = (line) => /^\s*([-*+]|\d+[.)])\s/.test(line) && line.trim().length >= 2;

function lineKind(line) {
  const t = line.trim();
  if (!t) return "blank";
  if (/^ {0,3}#{1,6}([ \t]|$)/.test(line)) return "heading";
  if (t.startsWith("|")) return "table";
  if (t.startsWith(">")) return "quote";
  if (t.startsWith("^") && blockIdIn(t) && t.slice(1) === blockIdIn(t)) return "id";
  if (isListLine(line)) return "list";
  return "text";
}

function blockLabel(line) {
  let t = line.trim();
  while (t.startsWith(">")) t = t.slice(1).trimStart();
  if (isListLine(t)) t = t.slice(t.indexOf(" ") + 1).trimStart();
  t = t.replace(/^\[[ xX]\] /, "");
  const id = blockIdIn(t);
  if (id) t = t.slice(0, t.length - id.length - 1).trimEnd();
  const chars = [...t];
  return chars.length <= 80 ? t : chars.slice(0, 80).join("").trimEnd() + "…";
}

/** The paragraphs, list items and quotes of a text: [{ id, start, end, text }] (1-based lines). */
export function blocksOf(text) {
  const out = [];
  const lines = text.split("\n");
  let fence = null;
  let open = false;
  let openKind = "";
  let front = lines.length > 0 && lines[0].trimEnd() === "---" && lines.slice(1).some((l) => l.trimEnd() === "---" || l.trimEnd() === "...");
  lines.forEach((raw, i) => {
    const n = i + 1;
    const line = raw.trimEnd();
    if (front) { if (n > 1 && (line === "---" || line === "...")) front = false; return; }
    if (fence) {
      const f = fenceOf(line);
      if (f && f.mark === fence.mark && f.len >= fence.len && f.rest.trim() === "") fence = null;
      return;
    }
    const f = fenceOf(line);
    if (f) { fence = f; open = false; return; }
    const kind = lineKind(line);
    if (kind === "blank" || kind === "heading" || kind === "table") { open = false; return; }
    if (kind === "id") {
      const last = out[out.length - 1];
      if (last && last.id === "" && last.end >= n - 2) last.id = blockIdIn(line);
      open = false;
      return;
    }
    if (open && (kind === "text" || (kind === "quote" && openKind === "quote"))) { out[out.length - 1].end = n; return; }
    out.push({ id: blockIdIn(line), start: n, end: n, text: blockLabel(line) });
    open = true;
    openKind = kind;
  });
  for (const b of out) if (b.end > b.start && !b.id) b.id = blockIdIn(lines[b.end - 1]);
  return out;
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export function newBlockId(taken) {
  let id = "";
  for (let g = 0; g < 50 && (!id || taken.has(id)); g++) {
    id = Array.from({ length: 6 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join("");
  }
  return id;
}

/** Gives the block starting at line `start` an id. null when no block starts there. */
export function identifyBlock(text, start, want) {
  const blocks = blocksOf(text);
  const taken = new Set(blocks.filter((b) => b.id).map((b) => b.id));
  const b = blocks.find((x) => x.start === start);
  if (!b) return null;
  if (b.id) return { text, id: b.id, created: false };
  const id = want && !taken.has(want) && [...want].every(isIdChar) ? want : newBlockId(taken);
  const lines = text.split("\n");
  const last = lines[b.end - 1];
  const cr = last.endsWith("\r");
  lines[b.end - 1] = (cr ? last.slice(0, -1) : last).trimEnd() + " ^" + id + (cr ? "\r" : "");
  return { text: lines.join("\n"), id, created: true };
}

// ---- unlinked mentions -------------------------------------------------------------------------------

export function aliasesOf(text) {
  const out = [];
  if (!text.startsWith("---") || !text.includes("alias")) return out;
  const lines = text.split("\n");
  let end = -1;
  if (lines[0].trimEnd() === "---") for (let i = 1; i < lines.length; i++) if (["---", "..."].includes(lines[i].trimEnd())) { end = i; break; }
  if (end < 0) return out;
  const add = (raw) => {
    let t = raw.trim();
    if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) t = t.slice(1, -1).trim();
    if (t) out.push(t);
  };
  let i = 1;
  while (i < end) {
    const line = lines[i++];
    if (/^[ \t]/.test(line)) continue;
    const c = line.indexOf(":");
    if (c < 0) continue;
    const k = line.slice(0, c).trim().toLowerCase();
    if (k !== "aliases" && k !== "alias") continue;
    const value = line.slice(c + 1).trim();
    if (value) {
      let v = value;
      if (v.startsWith("[")) { v = v.slice(1); const close = v.lastIndexOf("]"); if (close >= 0) v = v.slice(0, close); }
      v.split(",").forEach(add);
      continue;
    }
    while (i < end) {
      const t = lines[i].trim();
      if (t === "") i++;
      else if (t === "-" || t.startsWith("- ")) { add(t.slice(1)); i++; } else break;
    }
  }
  return out;
}

export function namesOf(idx, files, path) {
  const out = [];
  const seen = new Set();
  const f = files.get(path);
  for (const n of [noMd(fileOf(path)), ...aliasesOf((f && f.text) || "")]) {
    const k = n.toLowerCase();
    if (k && !seen.has(k)) { seen.add(k); out.push(n); }
  }
  return out;
}

function blockedRanges(s) {
  const out = codeSpans(s).slice();
  let m;
  const wiki = /\[\[/g;
  while ((m = wiki.exec(s))) { const close = s.indexOf("]]", m.index + 2); if (close < 0) break; out.push([m.index, close + 2]); wiki.lastIndex = close + 2; }
  const md = /\]\(/g;
  while ((m = md.exec(s))) {
    const open = s.lastIndexOf("[", m.index);
    const close = s.indexOf(")", m.index + 2);
    if (close < 0) break;
    if (open >= 0) { out.push([open, close + 1]); md.lastIndex = close + 1; }
  }
  const url = /:\/\//g;
  while ((m = url.exec(s))) {
    const begin = s.lastIndexOf(" ", m.index) + 1;
    let stop = s.indexOf(" ", m.index);
    if (stop < 0) stop = s.length;
    out.push([begin, stop]);
  }
  return out;
}

const isWordChar = (c) => /[\p{L}\p{N}_]/u.test(c);

function mentionContext(s, start, end) {
  const t = s.trim();
  const lead = s.length - s.trimStart().length;
  const cs = [...s.slice(0, start)].length - [...s.slice(0, lead)].length;
  const cl = [...s.slice(start, end)].length;
  const chars = [...t];
  if (chars.length <= 160) return [t, cs, cs + cl];
  let from = Math.max(0, cs - 60);
  if (cs + cl > from + 160) from = Math.min(cs, Math.max(0, cs + cl - 160));
  const to = Math.min(chars.length, from + 160);
  const shift = from > 0 ? 1 : 0;
  return [(from > 0 ? "…" : "") + chars.slice(from, to).join("") + (to < chars.length ? "…" : ""), cs - from + shift, cs - from + shift + cl];
}

function lineMentions(s, names, lineNo) {
  const lower = s.toLowerCase();
  if (lower.length !== s.length) return [];
  const found = [];
  for (const name of names) {
    const nl = name.toLowerCase();
    if (!nl || !lower.includes(nl)) continue;
    let pos = 0;
    for (;;) {
      const at = lower.indexOf(nl, pos);
      if (at < 0) break;
      const end = at + nl.length;
      pos = end;
      const before = at > 0 ? [...lower.slice(0, at)].pop() : "";
      const after = end < lower.length ? [...lower.slice(end)][0] : "";
      if ((before && isWordChar(before)) || (after && isWordChar(after))) continue;
      found.push([at, end]);
    }
  }
  if (!found.length) return [];
  const blocked = blockedRanges(s);
  found.sort((a, b) => a[0] - b[0] || b[1] - b[0] - (a[1] - a[0]));
  const out = [];
  let last = 0;
  for (const [a, b] of found) {
    if (a < last || blocked.some(([x, y]) => a < y && b > x)) continue;
    last = b;
    const [text, from, to] = mentionContext(s, a, b);
    out.push({ line: lineNo, n: out.length, start: a, end: b, matched: s.slice(a, b), text, from, to });
  }
  return out;
}

export function mentionsIn(text, names) {
  const out = [];
  const lines = text.split("\n");
  let fence = null;
  let front = lines[0] !== undefined && lines[0].trimEnd() === "---" && lines.slice(1).some((l) => ["---", "..."].includes(l.trimEnd()));
  lines.forEach((raw, i) => {
    const n = i + 1;
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (front) { if (n > 1 && ["---", "..."].includes(line.trimEnd())) front = false; return; }
    if (fence) {
      const f = fenceOf(line);
      if (f && f.mark === fence.mark && f.len >= fence.len && f.rest.trim() === "") fence = null;
      return;
    }
    const f = fenceOf(line);
    if (f) { fence = f; return; }
    if (/^ {0,3}#{1,6}([ \t]|$)/.test(line)) return;
    out.push(...lineMentions(line, names, n));
  });
  return out;
}

/** links.unlinked: `files` is the mock disk (path -> { text, mtime }). */
export function unlinked(idx, files, path) {
  const start = performance.now();
  const names = namesOf(idx, files, path);
  const hits = [];
  for (const [q, f] of files) {
    if (q === path || !isMd(q) || !f.text) continue;
    const lower = f.text.toLowerCase();
    if (!names.some((n) => lower.includes(n.toLowerCase()))) continue;
    const found = mentionsIn(f.text, names);
    if (found.length) hits.push([q, found]);
  }
  hits.sort((a, b) => (noMd(fileOf(a[0])).toLowerCase() < noMd(fileOf(b[0])).toLowerCase() ? -1 : 1));
  return {
    mentions: hits.slice(0, 200).map(([q, found]) => ({
      path: q, name: noMd(fileOf(q)), mtime: files.get(q).mtime, count: found.length,
      contexts: found.slice(0, 20).map((m) => ({ line: m.line, n: m.n, text: m.text, from: m.from, to: m.to, matched: m.matched })),
    })),
    total: hits.length, names, took_ms: performance.now() - start,
  };
}

/** The text with the mention linked, or null when it is not there any more. */
export function linkInText(idx, files, target, text, line, n, matched) {
  const m = mentionsIn(text, namesOf(idx, files, target)).find((x) => x.line === line && x.n === n);
  if (!m || m.matched !== matched) return null;
  const name = shortestLink(idx, target);
  const link = name === matched ? `[[${name}]]` : `[[${name}|${matched}]]`;
  const lines = text.split("\n");
  lines[line - 1] = lines[line - 1].slice(0, m.start) + link + lines[line - 1].slice(m.end);
  return lines.join("\n");
}

// ---- the health report ---------------------------------------------------------------------------------

/** vault.health: `files` is the mock disk (path -> { text | null, mtime }); hidden paths are not looked at. */
/**
 * `graph.get`: the same graph as graph.colibri. `tagsOf(text)` gives the tags of a note as written.
 * Nodes: notes, unresolved link targets, attachments (files a note links) and tags, as asked.
 */
export function graph(idx, files, opts, tagsOf) {
  const nodes = new Map();
  const order = [];
  const mk = (key, path, name, kind, exists) => {
    const n = { path, name, kind, exists, in: new Set(), out: new Set(), tags: [] };
    nodes.set(key, n);
    order.push(key);
    return n;
  };
  const paths = [...idx.notes.keys()].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0));
  for (const p of paths) {
    const n = mk(p, p, idx.notes.get(p).name, "note", true);
    const f = files.get(p);
    if (f && f.text != null) n.tags = tagsOf(f.text);
  }
  const connect = (from, to) => {
    if (from === to) return;
    nodes.get(from).out.add(to);
    nodes.get(to).in.add(from);
  };
  const exact = new Map();
  const tail = new Map();
  if (opts.include_attachments) {
    for (const p of files.keys()) {
      if (isMd(p) || /\.(base|canvas)$/i.test(p) || p.split("/").some((x) => x.startsWith("."))) continue;
      const lower = p.toLowerCase();
      exact.set(lower, p);
      const parts = lower.split("/");
      for (let k = 0; k < parts.length; k++) {
        const s = parts.slice(k).join("/");
        if (!tail.has(s)) tail.set(s, []);
        tail.get(s).push(p);
      }
    }
  }
  for (const p of paths) {
    const note = idx.notes.get(p);
    for (const l of note.links) {
      if (l.resolved) connect(p, l.resolved);
      else if (opts.include_unresolved) {
        const key = "?" + l.kind + ":" + l.target.toLowerCase();
        if (!nodes.has(key)) mk(key, l.target, l.target, "unresolved", false);
        nodes.get(key).in.add(p);
        nodes.get(p).out.add(key);
      }
    }
    if (opts.include_attachments) {
      for (const f of note.files) {
        let found = "";
        if (f.kind === "md") {
          const rel = normalize(f.target.startsWith("/") ? f.target : joinRel(dirOf(p), f.target));
          if (rel !== null) found = exact.get(rel.toLowerCase()) || "";
        } else {
          const list = tail.get(f.target.toLowerCase().replace(/^\//, ""));
          if (list) found = list.reduce((a, b) => (b.length < a.length || (b.length === a.length && b < a) ? b : a));
        }
        if (!found) continue;
        const key = "@" + found;
        if (!nodes.has(key)) mk(key, found, fileOf(found), "attachment", true);
        nodes.get(key).in.add(p);
        nodes.get(p).out.add(key);
      }
    }
    if (opts.include_tags) {
      for (const t of nodes.get(p).tags) {
        const key = "#" + t.toLowerCase();
        if (!nodes.has(key)) mk(key, "#" + t, "#" + t, "tag", true);
        nodes.get(key).in.add(p);
        nodes.get(p).out.add(key);
      }
    }
  }
  const outNodes = [];
  const edges = [];
  for (const key of order) {
    const n = nodes.get(key);
    outNodes.push({ path: n.path, name: n.name, kind: n.kind, exists: n.exists, links_in: n.in.size, links_out: n.out.size, tags: n.tags });
    for (const t of [...n.out].sort()) edges.push({ from: n.path, to: nodes.get(t).path });
  }
  return { nodes: outNodes, edges };
}

export function health(idx, files) {
  const start = performance.now();
  const paths = [...idx.notes.keys()].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  const incomingTo = new Map();
  for (const n of idx.notes.values()) for (const l of n.links) if (l.resolved && l.resolved !== n.path) incomingTo.set(l.resolved, true);
  const broken = [];
  const orphans = [];
  const empty = [];
  for (const p of paths) {
    const note = idx.notes.get(p);
    for (const l of note.links) {
      let kind = "";
      if (!l.resolved) kind = "note";
      else if (blockOf(l) && !hasBlock(idx, l.resolved, blockOf(l))) kind = "block";
      if (kind) broken.push({ path: p, name: note.name, line: l.line, target: l.target, raw: l.raw, kind, create: kind === "note" && l.kind === "wiki" });
    }
    if (!incomingTo.has(p) && !note.links.some((l) => l.resolved && l.resolved !== p)) orphans.push({ path: p, name: note.name, daily: p.toLowerCase().startsWith("daily/") });
    const f = files.get(p);
    if (f && f.text !== null && f.text.trim() === "") empty.push({ path: p, name: note.name });
  }
  const duplicates = [];
  for (const k of [...idx.byName.keys()].sort()) {
    const list = idx.byName.get(k);
    if (list.length > 1) duplicates.push({ name: idx.notes.get(list[0]).name, paths: [...list].sort() });
  }
  const usedPaths = new Set();
  const usedNames = new Set();
  for (const note of idx.notes.values()) {
    for (const f of note.files) {
      if (f.kind === "md") {
        const rel = normalize(f.target.startsWith("/") ? f.target : joinRel(dirOf(note.path), f.target));
        if (rel !== null) usedPaths.add(rel.toLowerCase());
      } else usedNames.add(f.target.toLowerCase().replace(/^\//, ""));
    }
  }
  const attachments = [];
  let fileCount = 0;
  for (const [p, f] of files) {
    if (isMd(p) || /\.(base|canvas)$/i.test(p) || p.split("/").some((x) => x.startsWith("."))) continue;
    fileCount++;
    const lower = p.toLowerCase();
    if (usedPaths.has(lower)) continue;
    const parts = lower.split("/");
    if (parts.some((_, k) => usedNames.has(parts.slice(k).join("/")))) continue;
    attachments.push({ path: p, size: f.text === null ? (f.size || 0) : f.text.length });
  }
  attachments.sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
  return {
    broken, orphans, attachments, empty, duplicates,
    counts: { broken: broken.length, orphans: orphans.length, attachments: attachments.length, empty: empty.length, duplicates: duplicates.length },
    notes: paths.length, files: fileCount, took_ms: performance.now() - start,
  };
}
