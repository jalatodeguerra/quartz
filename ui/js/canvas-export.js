// Vector and raster export of a canvas: one SVG (cards as rectangles with their text flattened to lines, edges, drawings,
// images embedded as data URLs) and a PNG made by painting that SVG at 2x. No DOM of the canvas is read: the view hands in the
// cards, edges and drawings to draw, the theme colours and loaders for what lives outside the file (note text, images).
import * as M from "./canvas-model.js";

export const EXPORT_PAD = 40;
const MAX_PX = 8192;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (v) => Math.round(v * 10) / 10;

let ctx2d = null;
/** A function that measures the width of text at a CSS font. */
function measurer() {
  if (!ctx2d) ctx2d = document.createElement("canvas").getContext("2d");
  return (text, font) => { ctx2d.font = font; return ctx2d.measureText(text).width; };
}

/** Words of `text` broken into lines no wider than `maxW`. */
function wrap(text, maxW, font, measure) {
  if (!text) return [""];
  const out = [];
  let line = "";
  for (const word of text.split(/(\s+)/)) {
    const next = line + word;
    if (!line || measure(next.trimEnd(), font) <= maxW) { line = next; continue; }
    out.push(line.trimEnd());
    line = word.trimStart();
    while (line && measure(line, font) > maxW) {
      let i = line.length - 1;
      while (i > 1 && measure(line.slice(0, i), font) > maxW) i--;
      out.push(line.slice(0, i));
      line = line.slice(i);
    }
  }
  out.push(line.trimEnd());
  return out;
}

const STYLES = {
  h1: { size: 22, weight: 700 }, h2: { size: 19, weight: 700 }, h3: { size: 16.5, weight: 700 },
  li: { size: 14, weight: 400 }, quote: { size: 14, weight: 400, indent: 12, soft: true }, code: { size: 12.5, weight: 400, mono: true },
  p: { size: 14, weight: 400 },
};

/** The `<text>` elements of markdown laid out in a box (x, y, w, h); text that does not fit is cut. `center`: middle of the box. */
function textBlock(text, box, t, measure, { center = false, fill } = {}) {
  const items = [];
  let height = 0;
  for (const ln of M.flattenMarkdown(text)) {
    const st = STYLES[ln.kind] || STYLES.p;
    const family = st.mono ? "ui-monospace, Consolas, monospace" : t.font;
    const font = `${st.weight} ${st.size}px ${family}`;
    const lh = st.size * 1.5;
    if (!ln.text) { height += lh * 0.5; items.push({ gap: lh * 0.5 }); continue; }
    for (const piece of wrap(ln.text, box.w - (st.indent || 0), font, measure)) {
      items.push({ text: piece, st, family, lh, y: height });
      height += lh;
    }
  }
  while (items.length && items[items.length - 1].gap) { height -= items.pop().gap; }
  let y0 = box.y + (center ? Math.max(0, (box.h - height) / 2) : 0);
  let out = "";
  for (const it of items) {
    if (it.gap) continue;
    const y = y0 + it.y + it.lh * 0.75;
    if (y > box.y + box.h) break;
    const anchorX = center ? box.x + box.w / 2 : box.x + (it.st.indent || 0);
    out += `<text x="${num(anchorX)}" y="${num(y)}" font-size="${it.st.size}" font-weight="${it.st.weight}" font-family="${esc(it.family)}" fill="${fill || (it.st.soft ? t.soft : t.text)}"${center ? ' text-anchor="middle"' : ""} xml:space="preserve">${esc(it.text)}</text>`;
  }
  return out;
}

const dashAttr = (style, width) => {
  const d = M.dashOf(style, width);
  return d ? ` stroke-dasharray="${d}"${style === "dotted" ? ' stroke-linecap="round"' : ""}` : "";
};

function shapeSvg(shape, n, fill, stroke, sw) {
  const { x, y, width: w, height: h } = n;
  const common = `fill="${fill}" stroke="${stroke}" stroke-width="${sw}"`;
  if (shape === "ellipse") return `<ellipse cx="${num(x + w / 2)}" cy="${num(y + h / 2)}" rx="${num(w / 2)}" ry="${num(h / 2)}" ${common}/>`;
  if (shape === "diamond") return `<polygon points="${num(x + w / 2)},${num(y)} ${num(x + w)},${num(y + h / 2)} ${num(x + w / 2)},${num(y + h)} ${num(x)},${num(y + h / 2)}" ${common}/>`;
  return `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="8" ${common}/>`;
}

/**
 * The SVG of a canvas. `o`: { nodes, edges, drawings, box ({x,y,w,h} in canvas units), theme ({bg, card, text, soft, border, faint,
 * acc, edge, font}), info(node) -> Promise<{kind, title, text?, image?}> }.
 */
export async function buildSvg(o) {
  const { nodes, edges, drawings, box, theme: t } = o;
  const measure = measurer();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const body = [];
  let clip = 0;

  for (const g of nodes.filter((n) => n.type === "group")) {
    const c = M.colorOf(g.color) || t.faint;
    body.push(`<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" rx="12" fill="${c}" fill-opacity="0.08" stroke="${c}" stroke-width="2" stroke-dasharray="8 6"/>`);
    if (g.label) body.push(`<text x="${g.x + 4}" y="${g.y - 8}" font-size="14" font-weight="600" font-family="${esc(t.font)}" fill="${t.soft}">${esc(g.label)}</text>`);
  }

  for (const e of edges) {
    const a = byId.get(e.fromNode);
    const z = byId.get(e.toNode);
    if (!a || !z) continue;
    const g = M.edgeGeometry(e, a, z);
    const c = M.colorOf(e.color) || t.edge;
    const w = g.look.width;
    const ends = M.endsOf(e);
    let s = `<path d="${g.d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round"${dashAttr(g.look.style, w)}/>`;
    if (ends.to) s += `<path d="${M.arrowPath(g.to.tip, g.to.dx, g.to.dy)}" fill="${c}"/>`;
    if (ends.from) s += `<path d="${M.arrowPath(g.from.tip, g.from.dx, g.from.dy)}" fill="${c}"/>`;
    if (typeof e.label === "string" && e.label) {
      const p = g.pointAt(g.look.labelAt);
      const tw = measure(e.label, `13px ${t.font}`) + 16;
      s += `<rect x="${num(p.x - tw / 2)}" y="${num(p.y - 12)}" width="${num(tw)}" height="24" rx="12" fill="${t.bg}" stroke="${t.border}"/>`
        + `<text x="${num(p.x)}" y="${num(p.y + 4.5)}" font-size="13" font-family="${esc(t.font)}" fill="${t.soft}" text-anchor="middle">${esc(e.label)}</text>`;
    }
    body.push(s);
  }

  for (const n of nodes.filter((x) => x.type !== "group")) {
    const c = M.colorOf(n.color);
    const stroke = c || t.border;
    const shape = M.shapeOf(n);
    const info = n.type === "text" ? { kind: "text", text: n.text || "" } : await o.info(n);
    let s = "";
    if (shape) {
      s += shapeSvg(shape, n, t.card, stroke, 2);
      if (c) s += shapeSvg(shape, n, c, "none", 0).replace("<", '<g fill-opacity="0.13"><').replace("/>", "/></g>");
      const inset = shape === "rect" ? 12 : shape === "ellipse" ? n.width * 0.15 : n.width * 0.25;
      const vin = shape === "rect" ? 8 : shape === "ellipse" ? n.height * 0.15 : n.height * 0.25;
      s += textBlock(info.text, { x: n.x + inset, y: n.y + vin, w: Math.max(10, n.width - inset * 2), h: Math.max(10, n.height - vin * 2) }, t, measure, { center: true });
      body.push(s);
      continue;
    }
    s += `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8" fill="${t.card}" stroke="${stroke}" stroke-width="2"/>`;
    if (c) s += `<rect x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="8" fill="${c}" fill-opacity="0.13"/>`;
    const id = "clip" + clip++;
    s += `<clipPath id="${id}"><rect x="${n.x + 1}" y="${n.y + 1}" width="${n.width - 2}" height="${n.height - 2}" rx="7"/></clipPath><g clip-path="url(#${id})">`;
    let top = n.y + 10;
    if (info.kind === "image" && info.image) {
      s += `<image href="${info.image}" x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" preserveAspectRatio="xMidYMid meet"/>`;
    } else {
      if (n.type !== "text") {
        s += `<text x="${n.x + 12}" y="${n.y + 23}" font-size="13" font-weight="600" font-family="${esc(t.font)}" fill="${t.soft}">${esc(info.title || "")}</text>`;
        s += `<line x1="${n.x}" x2="${n.x + n.width}" y1="${n.y + 33}" y2="${n.y + 33}" stroke="${t.border}"/>`;
        top = n.y + 42;
      }
      const text = n.type === "link" ? String(n.url || "") : info.text || (info.kind === "text" ? "" : info.note || "");
      s += textBlock(text, { x: n.x + 12, y: top, w: n.width - 24, h: n.y + n.height - top - 6 }, t, measure);
    }
    body.push(s + "</g>");
  }

  for (const d of drawings) {
    if (!M.validDrawing(d)) continue;
    const c = M.colorOf(d.color) || t.text;
    const hl = d.tool === "highlighter";
    let s = `<g transform="translate(${d.x} ${d.y})"><path d="${M.strokeD(d.points)}" fill="none" stroke="${c}" stroke-width="${d.width}" stroke-linecap="round" stroke-linejoin="round"${hl ? ' stroke-opacity="0.4"' : ""}/>`;
    if (d.tool === "arrow") s += `<path d="${M.drawingArrow(d)}" fill="${c}"/>`;
    body.push(s + "</g>");
  }

  const w = Math.ceil(box.w);
  const h = Math.ceil(box.h);
  return {
    width: w,
    height: h,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="${num(box.x)} ${num(box.y)} ${w} ${h}">`
      + `<rect x="${num(box.x)}" y="${num(box.y)}" width="${w}" height="${h}" fill="${t.bg}"/>${body.join("")}</svg>`,
  };
}

/** Base64 of text as UTF-8. */
export function textToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Paints an SVG text on a canvas at `scale` (less when it would pass 8192 px) and gives the PNG as base64. */
export function svgToPngBase64(svg, width, height, scale = 2) {
  const k = Math.min(scale, MAX_PX / Math.max(width, height, 1));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(width * k));
        c.height = Math.max(1, Math.round(height * k));
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/png").split(",")[1]);
      } catch (e) { reject(e); }
    };
    img.onerror = () => reject(new Error("the picture could not be made"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

/** A file of the vault as a data URL, or null. */
export async function fileDataUrl(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => resolve(null);
      fr.readAsDataURL(blob);
    });
  } catch (e) {
    return null;
  }
}
