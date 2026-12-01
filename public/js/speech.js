/**
 * Text-to-speech with speechSynthesis.
 * Replies are spoken sentence by sentence as they stream in; <board> content is skipped.
 */

let voices = [];
let voiceSelect, rateInput;
let gen = 0; // bumps on stop() so stale callbacks are ignored
const pending = new Set(); // hold references: Chrome can GC utterances before onend fires
let streaming = false;
let idleCallback = () => {};

export function setup({ voiceSelect: vs, rateInput: ri }) {
  voiceSelect = vs;
  rateInput = ri;
  const load = () => {
    voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
    const saved = localStorage.getItem("tutorVoice");
    voiceSelect.innerHTML = "";
    voices.forEach((v, i) => {
      const opt = new Option(`${v.name} (${v.lang})`, v.name);
      if (v.name === saved || (!saved && v.default) || (!saved && i === 0)) opt.selected = true;
      voiceSelect.add(opt);
    });
  };
  load();
  speechSynthesis.addEventListener?.("voiceschanged", load);
  voiceSelect.addEventListener("change", () => localStorage.setItem("tutorVoice", voiceSelect.value));
}

export const onIdle = (cb) => (idleCallback = cb);
export const isBusy = () => streaming || pending.size > 0;

function checkIdle() {
  if (!isBusy()) idleCallback();
}

// Strip anything that would sound odd read aloud.
function cleanForSpeech(text) {
  return text
    .replace(/```[\s\S]*?(```|$)/g, "")
    .replace(/\$[^$]*\$/g, "")
    .replace(/[*_#`$\\|>]/g, "")
    .replace(/\s=\s/g, " equals ")
    .replace(/\s+/g, " ")
    .trim();
}

export function speak(text) {
  const clean = cleanForSpeech(text);
  if (!clean) return;
  const u = new SpeechSynthesisUtterance(clean);
  const voice = voices.find((v) => v.name === voiceSelect?.value);
  if (voice) u.voice = voice;
  u.rate = Number(rateInput?.value || 1);
  const myGen = gen;
  pending.add(u);
  u.onend = u.onerror = () => {
    if (myGen !== gen) return;
    pending.delete(u);
    checkIdle();
  };
  speechSynthesis.speak(u);
}

export function stop() {
  gen++;
  pending.clear();
  streaming = false;
  speechSynthesis.cancel();
}

const OPEN = "<board>", CLOSE = "</board>";

/** Feeds a streaming reply to the speaker, skipping <board> sections. */
export class SpokenStream {
  #inBoard = false;
  #carry = "";
  #sentence = "";
  #gen = gen;

  constructor() {
    streaming = true;
  }

  feed(delta) {
    if (this.#gen !== gen) return;
    let s = this.#carry + delta;
    this.#carry = "";
    let spoken = "";
    while (s) {
      const tag = this.#inBoard ? CLOSE : OPEN;
      const i = s.indexOf(tag);
      if (i !== -1) {
        if (!this.#inBoard) spoken += s.slice(0, i);
        s = s.slice(i + tag.length);
        this.#inBoard = !this.#inBoard;
        if (!this.#inBoard) spoken += " ";
        continue;
      }
      // Hold back a possible partial tag at the end ("<bo").
      let hold = 0;
      for (let k = Math.min(tag.length - 1, s.length); k > 0; k--) {
        if (tag.startsWith(s.slice(-k))) { hold = k; break; }
      }
      if (!this.#inBoard) spoken += s.slice(0, s.length - hold);
      this.#carry = s.slice(s.length - hold);
      s = "";
    }
    this.#queue(spoken);
  }

  // Speak complete sentences as soon as they arrive.
  #queue(text) {
    this.#sentence += text;
    const m = this.#sentence.match(/^[\s\S]*[.!?]["')\]]*\s+|^[\s\S]*\n/);
    if (m) {
      speak(m[0]);
      this.#sentence = this.#sentence.slice(m[0].length);
    }
  }

  end() {
    if (this.#gen !== gen) return;
    if (!this.#inBoard) speak(this.#sentence + this.#carry);
    this.#sentence = this.#carry = "";
    streaming = false;
    checkIdle();
  }
}
