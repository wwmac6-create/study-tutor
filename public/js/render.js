import { marked } from "/vendor/marked/marked.esm.js";
import katex from "/vendor/katex/katex.mjs";
import DOMPurify from "/vendor/dompurify/purify.es.mjs";
import { registerSim } from "./sims.js";

/**
 * Renders tutor output: Markdown + LaTeX math + SVG diagrams, with
 * <board>…</board> sections shown as a highlighted "board" card.
 * Works on partial text while a reply is still streaming.
 */

const tex = (src, displayMode) =>
  katex.renderToString(src.trim(), { displayMode, throwOnError: false, strict: false });

const sanitizeSvg = (svg) => DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });

function renderBlock(md) {
  const stash = [];
  const keep = (html) => `%%STASH${stash.push(html) - 1}%%`;
  let s = md
    // Interactive simulations: a placeholder now; main.js swaps in a sandboxed frame once the reply is complete.
    .replace(/```sim\s*([\s\S]*?)```/g, (_, code) =>
      keep(`<div class="sim-slot" data-sim-id="${registerSim(code.trim())}"><span class="sim-pending">Interactive simulation</span></div>`))
    .replace(/```sim[\s\S]*$/, () => keep(`<div class="sim-slot building"><span class="sim-pending">Building an interactive simulation…</span></div>`))
    // Diagrams (complete, then a placeholder for one still streaming in).
    .replace(/```svg\s*([\s\S]*?)```/g, (_, svg) => keep(`<div class="diagram">${sanitizeSvg(svg)}</div>`))
    .replace(/```svg[\s\S]*$/, () => keep(`<div class="diagram pending">Drawing diagram…</div>`))
    // Math: protect it from the Markdown parser.
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => keep(tex(t, true)))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => keep(tex(t, true)))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => keep(tex(t, false)))
    .replace(/(^|[^\\$\w])\$(?=\S)([^$\n]*?\S)\$(?!\d)/g, (_, pre, t) => pre + keep(tex(t, false)))
    // Hide an unclosed display-math block while it streams.
    .replace(/\$\$[^$]*$/, "");
  const html = DOMPurify.sanitize(marked.parse(s, { breaks: true, gfm: true }));
  return html.replace(/%%STASH(\d+)%%/g, (_, n) => stash[Number(n)]);
}

function splitBoard(src) {
  // Drop a half-typed tag at the very end of a streaming reply.
  src = src.replace(/<\/?(b(o(a(r(d)?)?)?)?)?$/, "");
  const parts = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("<board>", i);
    if (open === -1) {
      parts.push({ board: false, text: src.slice(i) });
      break;
    }
    if (open > i) parts.push({ board: false, text: src.slice(i, open) });
    const close = src.indexOf("</board>", open + 7);
    if (close === -1) {
      parts.push({ board: true, text: src.slice(open + 7) });
      break;
    }
    parts.push({ board: true, text: src.slice(open + 7, close) });
    i = close + 8;
  }
  return parts;
}

export function renderRich(src) {
  return splitBoard(src)
    .filter((p) => p.board || p.text.trim())
    .map((p) => (p.board ? `<div class="board"><div class="board-label">Board</div>${renderBlock(p.text)}</div>` : renderBlock(p.text)))
    .join("");
}

/** Problem statements and other plain Markdown + math (no board). */
export const renderMarkdown = renderBlock;

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * The student's own messages: plain text with math rendered, and nothing else interpreted
 * (no Markdown, so "m*g*h" stays as typed).
 */
export function renderMathText(src) {
  const stash = [];
  const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;
  const s = src
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => keep(tex(t, true)))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => keep(tex(t, true)))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => keep(tex(t, false)))
    .replace(/(^|[^\\$\w])\$(?=\S)([^$\n]*?\S)\$(?!\d)/g, (_, pre, t) => pre + keep(tex(t, false)));
  return escapeHtml(s)
    .replace(/\n/g, "<br>")
    .replace(/\u0000(\d+)\u0000/g, (_, n) => stash[Number(n)]);
}

/** True if the text contains math delimiters worth rendering. */
export const hasMath = (s) => /\$[^$\n]*\S[^$\n]*\$|\\\(|\\\[/.test(s);
