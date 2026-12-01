/**
 * Records one utterance from the microphone and returns it as 16 kHz mono audio for Whisper.
 * Stops on its own after a pause in speech (onSilence), and reports the input level (onLevel)
 * so the UI can show that the mic is actually hearing you.
 */

const SAMPLE_RATE = 16000; // what Whisper expects
const SILENCE_MS = 1500; // pause after speech that ends the utterance
const NO_SPEECH_MS = 8000; // give up if nothing is said
const MAX_MS = 60000;

export class Recorder {
  #stream; #ctx; #analyser; #media; #chunks = []; #timer; #startedAt = 0;
  #noiseFloor = 0; #lastVoice = 0; #heardSpeech = false; #stopped = false; #levelsWork = true;

  constructor({ onLevel = () => {}, onSilence = () => {} } = {}) {
    this.onLevel = onLevel;
    this.onSilence = onSilence;
  }

  /** Throws a DOMException (NotAllowedError, NotFoundError, …) if the mic can't be used. */
  async start() {
    this.#stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.#ctx = new AudioContext();
    // Chrome can create the context "suspended" (e.g. if the permission prompt took a while), which makes
    // the level meter read pure silence. Resume it; if that's not allowed, skip voice detection entirely
    // (keep everything that's recorded and let the user tap to stop) rather than wrongly hear nothing.
    if (this.#ctx.state !== "running") await this.#ctx.resume().catch(() => {});
    this.#levelsWork = this.#ctx.state === "running";
    if (!this.#levelsWork) this.#heardSpeech = true;
    this.#analyser = this.#ctx.createAnalyser();
    this.#analyser.fftSize = 2048;
    this.#ctx.createMediaStreamSource(this.#stream).connect(this.#analyser);

    this.#media = new MediaRecorder(this.#stream);
    this.#media.ondataavailable = (e) => e.data.size && this.#chunks.push(e.data);
    this.#media.start();
    this.#startedAt = performance.now();
    this.#timer = setInterval(() => this.#tick(), 50);
  }

  #tick() {
    if (!this.#levelsWork) {
      if (performance.now() - this.#startedAt > MAX_MS) {
        clearInterval(this.#timer);
        this.onSilence();
      }
      return;
    }
    const buf = new Float32Array(this.#analyser.fftSize);
    this.#analyser.getFloatTimeDomainData(buf);
    const rms = Math.sqrt(buf.reduce((s, x) => s + x * x, 0) / buf.length);
    const now = performance.now(), elapsed = now - this.#startedAt;

    // Learn the room's background level in the first 300 ms, then treat clearly louder input as speech.
    if (elapsed < 300) this.#noiseFloor = Math.max(this.#noiseFloor, rms);
    const threshold = Math.max(0.012, this.#noiseFloor * 2.5);
    if (elapsed >= 300 && rms > threshold) {
      this.#heardSpeech = true;
      this.#lastVoice = now;
    }
    this.onLevel(Math.min(1, rms / 0.15));

    const pausedAfterSpeech = this.#heardSpeech && now - this.#lastVoice > SILENCE_MS;
    const nothingSaid = !this.#heardSpeech && elapsed > NO_SPEECH_MS;
    if (pausedAfterSpeech || nothingSaid || elapsed > MAX_MS) {
      clearInterval(this.#timer);
      this.onSilence();
    }
  }

  /** Stop and return { audio: Float32Array (16 kHz mono) | null, heardSpeech }. */
  async stop() {
    if (this.#stopped) return { audio: null, heardSpeech: false };
    this.#stopped = true;
    clearInterval(this.#timer);
    const done = new Promise((resolve) => (this.#media.onstop = resolve));
    if (this.#media.state !== "inactive") this.#media.stop();
    await done;
    this.#release();
    if (!this.#heardSpeech || !this.#chunks.length) return { audio: null, heardSpeech: false };

    // Decode the recording and resample to 16 kHz in one step.
    const blob = new Blob(this.#chunks, { type: this.#media.mimeType });
    const decodeCtx = new AudioContext({ sampleRate: SAMPLE_RATE });
    try {
      const decoded = await decodeCtx.decodeAudioData(await blob.arrayBuffer());
      let audio = decoded.getChannelData(0);
      if (decoded.numberOfChannels > 1) {
        const right = decoded.getChannelData(1);
        audio = audio.map((x, i) => (x + right[i]) / 2);
      }
      // Double-check the recording itself isn't silent (Whisper tends to "hear" words like "you" in silence).
      let peak = 0;
      for (let i = 0; i < audio.length; i++) peak = Math.max(peak, Math.abs(audio[i]));
      if (peak < 0.01) return { audio: null, heardSpeech: false };
      // Copy out of the AudioBuffer so the data can be transferred to the worker.
      return { audio: new Float32Array(audio), heardSpeech: true };
    } finally {
      decodeCtx.close();
    }
  }

  cancel() {
    if (this.#stopped) return;
    this.#stopped = true;
    clearInterval(this.#timer);
    if (this.#media?.state !== "inactive") this.#media?.stop();
    this.#release();
  }

  #release() {
    this.#stream?.getTracks().forEach((t) => t.stop()); // turns off the mic indicator
    this.#ctx?.close();
    this.onLevel(0);
  }
}
