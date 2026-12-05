// Completion after "#": the tags of the vault, with how many notes have each (backend method
// tags.complete, best match first). It only starts where a tag can start (see tags.js): not for a
// heading's "# ", not in "Note#Heading", "[[#Heading", "](#anchor", code, links or the front matter.
import { request } from "./backend.js";
import { startsTag, frontMatterEnd, inNonText } from "./tags.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPED = /#([\p{L}\p{N}_\/-]*)$/u;

/** What is being typed at `pos`: { from, query } (from is the position after the #), or null. */
export function tagContext(st, pos) {
  const line = st.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const m = TYPED.exec(before);
  if (!m) return null;
  const hash = before.length - m[0].length;
  if (!startsTag(before.slice(0, hash))) return null;
  // `[[#`, `![[#` and `[[Note #` belong to link completion.
  if (/\[\[[^\]]*$/.test(before.slice(0, hash))) return null;
  if (line.number <= frontMatterEnd(st.doc)) return null;
  if (inNonText(st, line.from + hash)) return null;
  return { from: pos - m[1].length, query: m[1] };
}

export async function tagSource(context) {
  const ctx = tagContext(context.state, context.pos);
  if (!ctx) return null;
  await sleep(40); // typing fast: only the last question is sent
  if (context.aborted) return null;
  let list;
  try {
    list = await request("tags.complete", { query: ctx.query });
  } catch (e) {
    return null;
  }
  if (context.aborted || !list.length) return null;
  return {
    from: ctx.from,
    filter: false,
    options: list.map((t, i) => ({
      label: t.tag,
      detail: t.count + (t.count === 1 ? " note" : " notes"),
      type: "tag",
      boost: -i,
      apply: (view, c, from, to) => view.dispatch({ changes: { from, to, insert: t.tag }, selection: { anchor: from + t.tag.length }, userEvent: "input.complete" }),
    })),
  };
}
