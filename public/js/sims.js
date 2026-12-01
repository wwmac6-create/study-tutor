/**
 * Interactive simulations written by the tutor (```sim blocks).
 *
 * The tutor's code is untrusted, so each simulation runs in a sandboxed iframe:
 *  - sandbox="allow-scripts" without allow-same-origin gives it an opaque origin, so it can't read
 *    this page, its storage, or call the app's API;
 *  - a Content-Security-Policy inside the frame blocks all network access (no fetch, images, or scripts
 *    from anywhere) and the sandbox blocks popups, forms, and navigating the page.
 * The only channel back is postMessage, used to report the frame's height and errors.
 */

const registry = new Map(); // id -> code

function hashCode(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Remember a simulation's code; returns an id for the placeholder element. */
export function registerSim(code) {
  const id = `sim-${hashCode(code)}`;
  registry.set(id, code);
  return id;
}

const FRAME_CSS = `
:root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6e6e73; --bg: #ffffff; --panel: #f5f5f7; --grid: #e5e5ea;
  --accent: #007aff; --accent2: #ff9500; --good: #34c759; --bad: #ff3b30; }
@media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --muted: #98989d; --bg: #1c1c1e; --panel: #2c2c2e; --grid: #3a3a3c;
  --accent: #0a84ff; --accent2: #ff9f0a; --good: #30d158; --bad: #ff453a; } }
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Helvetica Neue", system-ui, sans-serif; }
body { padding: 12px 14px; }
canvas, svg { max-width: 100%; display: block; }
label { display: flex; align-items: center; gap: 10px; margin: 6px 0; font-size: 13px; }
input[type=range] { flex: 1; accent-color: var(--accent); }
button { font: inherit; font-weight: 500; border: none; border-radius: 980px; padding: 6px 14px; background: var(--panel); color: var(--accent); cursor: pointer; }
button:hover { filter: brightness(0.96); }
output, .readout { font-variant-numeric: tabular-nums; font-weight: 600; min-width: 4.5em; text-align: right; }
h1, h2, h3 { font-size: 14px; margin: 0 0 6px; }
#sim-error { display: none; color: var(--bad); background: rgba(255,59,48,.08); border-radius: 8px; padding: 8px 10px; font-size: 13px; margin-top: 8px; }
`;

function frameDocument(code, id) {
  // The first script runs before the tutor's code so errors and size changes are always reported.
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">
<style>${FRAME_CSS}</style>
<script>
  const SIM_ID = ${JSON.stringify(id)};
  const report = () => parent.postMessage({ type: "sim-height", id: SIM_ID, height: document.documentElement.scrollHeight }, "*");
  window.addEventListener("error", (e) => {
    const box = document.getElementById("sim-error");
    if (box) { box.textContent = "This simulation hit an error: " + e.message; box.style.display = "block"; }
    parent.postMessage({ type: "sim-error", id: SIM_ID, message: String(e.message) }, "*");
    report();
  });
  window.addEventListener("load", () => { report(); new ResizeObserver(report).observe(document.documentElement); });
</script></head><body>
${code}
<div id="sim-error"></div>
</body></html>`;
}

/** Replace simulation placeholders inside `root` with live sandboxed frames (once each). */
export function hydrateSims(root) {
  for (const slot of root.querySelectorAll(".sim-slot[data-sim-id]:not(.hydrated)")) {
    const id = slot.dataset.simId;
    const code = registry.get(id);
    if (!code) continue;
    slot.classList.add("hydrated");
    const frame = document.createElement("iframe");
    frame.className = "sim-frame";
    frame.title = "Interactive simulation";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.loading = "lazy";
    frame.dataset.simId = id;
    frame.srcdoc = frameDocument(code, id);
    const reload = Object.assign(document.createElement("button"), { type: "button", className: "sim-reset", textContent: "↺ Restart" });
    reload.addEventListener("click", () => (frame.srcdoc = frameDocument(code, id)));
    slot.replaceChildren(
      Object.assign(document.createElement("div"), { className: "sim-head" }),
      frame,
    );
    slot.firstChild.append(Object.assign(document.createElement("span"), { textContent: "Interactive" }), reload);
  }
}

// Size each frame to its content. Only trust messages from our own frames.
window.addEventListener("message", (e) => {
  if (!e.data || typeof e.data !== "object") return;
  const frame = [...document.querySelectorAll("iframe.sim-frame")].find((f) => f.contentWindow === e.source);
  if (!frame) return;
  if (e.data.type === "sim-height") {
    const h = Math.max(120, Math.min(900, Number(e.data.height) || 0));
    frame.style.height = `${h}px`;
  } else if (e.data.type === "sim-error") {
    console.warn("Simulation error:", e.data.message);
  }
});
