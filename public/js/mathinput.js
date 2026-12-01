/**
 * Formula editor for text boxes, using MathLive (https://mathlive.io).
 * Type like a calculator (x^2, v_0, a/b, sqrt, pi, theta…) and it formats as you go; "Insert" puts the
 * formula into the box as $LaTeX$. With the cursor inside an existing $…$, the editor opens
 * on that formula and replaces it.
 * MathLive (~800 KB) is only loaded the first time the editor opens.
 */

let mathlive = null;

async function loadMathLive() {
  if (mathlive) return mathlive;
  mathlive = await import("/vendor/mathlive/mathlive.min.mjs");
  mathlive.MathfieldElement.fontsDirectory = "/vendor/mathlive/fonts";
  mathlive.MathfieldElement.soundsDirectory = null; // no keypress clicks
  return mathlive;
}

/** Find the $…$ formula around the caret, if any. */
function formulaAtCaret(text, caret) {
  const re = /\$([^$\n]+)\$/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index, end = m.index + m[0].length;
    if (caret >= start && caret <= end) return { start, end, latex: m[1] };
  }
  return null;
}

/**
 * One editor panel that can serve one or more text boxes.
 * @param {{ panel: HTMLElement, button?: HTMLElement, textarea?: HTMLTextAreaElement, onChange?: () => void }} opts
 *   `button`/`textarea` wire up a single box; use `openFor()` / `attach()` to target other boxes.
 */
export function setupMathInput({ button = null, panel, textarea = null, onChange = () => {} }) {
  const holder = panel.querySelector(".math-field-holder");
  const insertBtn = panel.querySelector("[data-math=insert]");
  const cancelBtn = panel.querySelector("[data-math=cancel]");
  const keyboardBtn = panel.querySelector("[data-math=keyboard]");
  let field = null;
  let replacing = null; // { start, end } when editing an existing formula
  let target = textarea, changed = onChange, toggle = button;

  async function open() {
    const { MathfieldElement } = await loadMathLive();
    if (!field) {
      field = new MathfieldElement();
      field.mathVirtualKeyboardPolicy = "manual"; // on-screen keyboard only when asked for
      field.smartFence = false; // smart brackets close early when you type a space (e.g. "sin theta"), which surprises people
      field.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          insert();
        } else if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      }, { capture: true });
      holder.append(field);
    }
    const caret = target.selectionStart ?? target.value.length;
    const existing = formulaAtCaret(target.value, caret);
    replacing = existing ? { start: existing.start, end: existing.end } : null;
    field.value = existing?.latex ?? "";
    insertBtn.textContent = existing ? "Update" : "Insert";
    panel.hidden = false;
    toggle?.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => field.focus());
  }

  function close({ focusText = true } = {}) {
    if (panel.hidden) return;
    panel.hidden = true;
    toggle?.setAttribute("aria-expanded", "false");
    window.mathVirtualKeyboard?.hide();
    if (focusText) target?.focus();
  }

  function insert() {
    const latex = field.getValue("latex").trim();
    if (!latex) return close();
    const text = target.value;
    const formula = `$${latex}$`;
    let start, end;
    if (replacing) {
      ({ start, end } = replacing);
    } else {
      start = target.selectionStart ?? text.length;
      end = target.selectionEnd ?? text.length;
    }
    // Keep a space between the formula and surrounding words.
    const before = text.slice(0, start), after = text.slice(end);
    const padL = before && !/\s$/.test(before) ? " " : "";
    const padR = after && !/^\s/.test(after) ? " " : after ? "" : " ";
    target.value = before + padL + formula + padR + after;
    const caret = (before + padL + formula + padR).length;
    close();
    target.setSelectionRange(caret, caret);
    changed();
  }

  /** Open the editor for a particular text box (and its toggle button, if any). Toggles if already open for it. */
  function openFor(ta, onTaChange = () => {}, btn = null) {
    if (!panel.hidden && target === ta) return close();
    if (!panel.hidden) close({ focusText: false });
    target = ta;
    changed = onTaChange;
    toggle = btn;
    open();
  }

  /** Option+= (Alt+= on Windows) opens the editor, the same shortcut Word uses for equations. */
  function attach(ta, onTaChange = () => {}, btn = null) {
    ta.addEventListener("keydown", (e) => {
      if (e.altKey && e.code === "Equal") {
        e.preventDefault();
        openFor(ta, onTaChange, btn);
      }
    });
  }

  if (button && textarea) button.addEventListener("click", () => openFor(textarea, onChange, button));
  if (textarea) attach(textarea, onChange, button);
  insertBtn.addEventListener("click", insert);
  cancelBtn.addEventListener("click", () => close());
  keyboardBtn.addEventListener("click", () => {
    const kb = window.mathVirtualKeyboard;
    if (!kb) return;
    kb.visible ? kb.hide() : kb.show();
    field?.focus();
  });

  return { open, close, openFor, attach };
}
