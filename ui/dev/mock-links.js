// The link index of the mock backend: the same rules as links.colibri (what is a link, how a target is
// resolved, how links are rewritten after a rename or move), recomputed from the mock's files on every
// question because the mock vault is tiny. Offsets are in UTF-16 units here (bytes in Colibri); only
// this file looks at them.

const FILE_EXTS = new Set("png jpg jpeg gif webp avif bmp svg ico pdf mp3 wav ogg m4a mp4 webm mov mkv zip txt csv json".split(" "));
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
        if ((trimmed === "" && heading === "") || (/\.([a-z0-9]+)$/i.exec(fileOf(trimmed)) && FILE_EXTS.has(RegExp.$1.toLowerCase()))) continue;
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
        if (!decoded || /^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith("//") || !isMd(decoded)) continue;
        let heading = hash >= 0 ? raw.slice(hash + 1) : "";
        try { heading = decodeURIComponent(heading); } catch (e) { /* as written */ }
        links.push(link("md", m[3] === "!", decoded, heading, m[4], line, rawAt, rawAt + rawPath.length, s, start, end));
      }
    }
  });
  return { links, headings };
}

/** The index over `files` (a Map of path -> { text }): only the .md notes. */
export function build(files) {
  const idx = { notes: new Map(), byName: new Map(), byLpath: new Map(), recent: [] };
  for (const [path, f] of files) {
    if (!isMd(path) || f.text == null) continue;
    const { links, headings } = parse(f.text);
    const name = noMd(fileOf(path));
    idx.notes.set(path, { path, name, key: name.toLowerCase(), lpath: noMd(path).toLowerCase(), links, headings });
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
