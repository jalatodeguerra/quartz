// Inline SVG icons (24x24 grid, stroke based).
// The file-type and folder icons follow Lucide (https://lucide.dev, ISC licence, Copyright (c) Lucide
// Contributors / Cole Bemis 2013-2022). The rest are drawn for this app in the same style.

const FILE = '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>';

const PATHS = {
  // file types
  note: FILE + '<path d="M10 9H8M16 13H8M16 17H8"/>',
  file: FILE,
  code: FILE + '<path d="m10 13-2 2 2 2M14 17l2-2-2-2"/>',
  pdf: FILE + '<path d="M9 13h1.5a1.5 1.5 0 0 1 0 3H9v-3zM14 16v-3h2M14 14.5h1.5"/>',
  canvas: '<rect x="3" y="3" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/><rect x="14" y="4" width="7" height="5" rx="1.5"/><path d="M10 6h4M6 9v6a3 3 0 0 0 3 3h5"/>',
  group: '<rect x="3" y="4" width="18" height="16" rx="2" stroke-dasharray="3 3"/><rect x="7" y="9" width="6" height="6" rx="1"/>',
  graph: '<circle cx="6" cy="7" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="12" cy="18" r="2.4"/><path d="M8.2 8l2.3 7.8M15.9 7.7 13.3 15.8M8.4 7.1l7.2-.9"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  "text-card": '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10h10M7 14h6"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 10v10"/>',
  columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>',
  board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 8v5M12 8v8M16 8v3"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4-2v-4z"/>',
  "arrow-up": '<path d="M12 19V5M6 11l6-6 6 6"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  "folder-open": '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  // chrome
  logo: '<path d="M4 20c6 0 9-4 11-9l5-3-5-1c-2-3-6-3-8 0 3 0 4 2 4 4-2 4-4 7-7 9z"/>',
  "panel-left": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  "panel-left-close": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M16 10l-2 2 2 2"/>',
  "panel-right": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  "panel-right-close": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16M8 10l2 2-2 2"/>',
  files: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v2.6M12 18.9v2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M2.5 12h2.6M18.9 12h2.6M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  forward: '<path d="m9 6 6 6-6 6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  "split-right": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  "split-down": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  minus: '<path d="M5 12h14"/>',
  health: '<path d="M3 12h4l2-5 4 10 2-5h6"/>',
  hash: '<path d="M5 9h15M4 15h15M10 3 8 21M16 3l-2 18"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  vault: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="12" cy="12" r="3"/>',
  switch: '<path d="m7 9 5-5 5 5M7 15l5 5 5-5"/>',
  "note-plus": FILE + '<path d="M9 15h6M12 18v-6"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  warn: '<path d="M12 3 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  script: '<path d="m5 8 4 4-4 4M12 17h7"/>',
  terminal: '<path d="m5 8 5 4-5 4M12 17h7"/>',
  grid: '<path d="M4 4h16v16H4zM4 12h16M12 4v16"/>',
  layout: '<path d="M4 4v16"/><rect x="8" y="5" width="12" height="5" rx="1"/><rect x="8" y="14" width="7" height="5" rx="1"/>',
  pen: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z"/><path d="m14.5 6.5 3 3"/>',
  highlighter: '<path d="m9 11 5 5-5 3-3-3zM14 6l4 4-4.5 4.5-4-4z"/><path d="M4 21h8"/>',
  eraser: '<path d="m7 20-4-4a2 2 0 0 1 0-2.8L13.5 2.7a2 2 0 0 1 2.8 0l4.9 4.9a2 2 0 0 1 0 2.8L12 19.5"/><path d="M7 20h13M9 8l7 7"/>',
  "shape-rect": '<rect x="4" y="5" width="16" height="14" rx="2"/>',
  "shape-ellipse": '<ellipse cx="12" cy="12" rx="9" ry="7"/>',
  "shape-diamond": '<path d="M12 3 21 12 12 21 3 12z"/>',
  "tool-line": '<path d="M5 19 19 5"/>',
  "tool-arrow": '<path d="M5 19 19 5M10 5h9v9"/>',
  cursor: '<path d="m5 3 14 8-6 2-2 6z"/>',
  shapes: '<rect x="3" y="12" width="9" height="9" rx="1.5"/><circle cx="16.5" cy="7.5" r="4.5"/>',
  present: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8M10 8.5v3l3-1.5z"/>',
  export: '<path d="M12 3v12M7 8l5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
  minimap: '<rect x="3" y="4" width="18" height="16" rx="2"/><rect x="12" y="11" width="6" height="6" rx="1"/>',
  tidy: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  "folder-plus": '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="M12 10v6M9 13h6"/>',
};

export function icon(name, size = 16, cls = "", width = 1.8) {
  const body = PATHS[name];
  if (!body) throw new Error("unknown icon " + name);
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${cls ? ` class="${cls}"` : ""}>${body}</svg>`;
}

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg", "avif"]);
const CODE = new Set(["js", "mjs", "ts", "json", "py", "rs", "css", "html", "htm", "xml", "yml", "yaml", "toml", "sh", "ps1", "bat", "colibri", "cbi", "c", "h", "cpp", "cs", "java", "go", "lua", "sql", "ini"]);

/** "md" | "image" | "pdf" | "base" | "canvas" | "graph" | "code" | "other" for a file extension (lower case, no dot). */
export function fileKind(ext) {
  ext = (ext || "").toLowerCase();
  if (ext === "md" || ext === "markdown") return "md";
  if (IMAGE.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (ext === "base") return "base";
  if (ext === "canvas") return "canvas";
  if (ext === "graph") return "graph";
  if (CODE.has(ext)) return "code";
  return "other";
}

export function isPreviewable(ext) {
  const k = fileKind(ext);
  return k !== "image" && k !== "pdf";
}

/** Icon markup for a tree node. */
export function fileIcon(node, size = 14, expanded = false) {
  if (node.kind === "folder") return icon(expanded ? "folder-open" : "folder", size, "fi");
  const kind = fileKind(node.ext);
  if (kind === "md") return icon("note", size, "fi");
  if (kind === "image") return icon("image", size, "fi fi-image");
  if (kind === "pdf") return icon("pdf", size, "fi fi-pdf");
  if (kind === "base") return icon("table", size, "fi fi-base");
  if (kind === "canvas") return icon("canvas", size, "fi fi-base");
  if (kind === "graph") return icon("graph", size, "fi fi-base");
  if (kind === "code") return icon("code", size, "fi fi-code");
  return icon("file", size, "fi");
}
