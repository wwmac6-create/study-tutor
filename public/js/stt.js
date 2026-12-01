/** Main-thread wrapper around the Whisper worker. */

let worker = null;
let ready = false;
let nextId = 1;
const pending = new Map(); // id -> { resolve, reject }
const fileProgress = new Map(); // file -> { loaded, total }
let progressCallback = () => {};

export const isReady = () => ready;
export const onProgress = (cb) => (progressCallback = cb);

function getWorker() {
  if (worker) return worker;
  worker = new Worker("/js/stt-worker.js", { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data.type === "progress") {
      fileProgress.set(data.file, { loaded: data.loaded, total: data.total });
      let loaded = 0, total = 0;
      for (const f of fileProgress.values()) {
        loaded += f.loaded;
        total += f.total;
      }
      if (total) progressCallback(loaded / total);
    } else if (data.type === "ready") {
      ready = true;
      console.info(`Speech model ready (${data.device})`);
    } else if (data.type === "result" || data.type === "error") {
      const p = pending.get(data.id);
      pending.delete(data.id);
      if (!p) return;
      if (data.type === "result") p.resolve(data.text);
      else p.reject(new Error(data.error));
    }
  };
  worker.onerror = (e) => {
    console.error("Speech worker crashed:", e.message);
    for (const p of pending.values()) p.reject(new Error("The speech model failed to load."));
    pending.clear();
    worker = null;
  };
  return worker;
}

/** Start downloading/loading the model in the background (safe to call repeatedly). */
export function preload() {
  if (!ready) getWorker().postMessage({ type: "load" });
}

// Whisper sometimes "hears" these in silence or noise; treat them as nothing said.
const NON_SPEECH = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g;

/** @param {Float32Array} audio 16 kHz mono  @returns {Promise<string>} */
export function transcribe(audio) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve: (text) => resolve(text.replace(NON_SPEECH, "").replace(/\s+/g, " ").trim()), reject });
    getWorker().postMessage({ type: "transcribe", id, audio }, [audio.buffer]);
  });
}
