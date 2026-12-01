/**
 * Runs OpenAI's open-source Whisper speech recognition model in the browser (via transformers.js),
 * off the main thread. Audio never leaves the computer. The model downloads once and is cached.
 */
import { pipeline, env } from "/vendor/transformers/transformers.min.js";

const MODEL = "onnx-community/whisper-base.en";

env.allowLocalModels = false; // models come from the Hugging Face hub, then the browser cache
env.backends.onnx.wasm.wasmPaths = "/vendor/ort/"; // serve the runtime ourselves instead of from a CDN

let loading = null;

async function hasWebGPU() {
  try {
    return Boolean(self.navigator?.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    return false;
  }
}

function load() {
  loading ??= (async () => {
    const webgpu = await hasWebGPU();
    const options = webgpu
      ? { device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } }
      : { device: "wasm", dtype: "q8" };
    const asr = await pipeline("automatic-speech-recognition", MODEL, {
      ...options,
      progress_callback: (p) => {
        if (p.status === "progress") postMessage({ type: "progress", file: p.file, loaded: p.loaded, total: p.total });
      },
    });
    postMessage({ type: "ready", device: options.device });
    return asr;
  })();
  loading.catch(() => (loading = null)); // allow a retry after a failed download
  return loading;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      await load();
    } else if (data.type === "transcribe") {
      const asr = await load();
      // Long utterances are handled in overlapping 30-second chunks.
      const out = await asr(data.audio, { chunk_length_s: 30, stride_length_s: 5 });
      postMessage({ type: "result", id: data.id, text: out.text });
    }
  } catch (err) {
    postMessage({ type: "error", id: data.id, error: String(err?.message || err) });
  }
};
