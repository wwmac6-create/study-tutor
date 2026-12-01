import { renderRich, renderMarkdown, renderMathText, hasMath } from "./render.js";
import { setupMathInput } from "./mathinput.js";
import { setupExams } from "./exams.js";
import { hydrateSims } from "./sims.js";
import * as speech from "./speech.js";
import { prepareFiles, forUpload, fileIcon, ACCEPT } from "./uploads.js";
import { Recorder } from "./recorder.js";
import * as stt from "./stt.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};
const postJSON = (url, body, signal) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });

const log = $("log"), statusEl = $("status"), micBtn = $("micBtn");
const textForm = $("textForm"), textInput = $("textInput");
const handsFree = $("handsFree"), rateInput = $("rate");

const MAX_ATTACHMENTS = 5;
const MAX_MATERIALS = 10;

// ---------- State ----------
let sessionId = localStorage.getItem("tutorSession") || newSessionId();
let mode = localStorage.getItem("tutorMode") === "text" ? "text" : "voice";
let study = { subject: "", materials: [], problems: [], topics: [], currentProblemId: null };
let attachments = []; // files attached to the next message ("your work")
let busy = false; // waiting on a tutor reply
let controller = null;
let listenAfterReply = false; // hands-free resumes only after a real reply, not a voice preview
let uploading = false;
let examsUI = null; // practice exams (set up below)

function newSessionId() {
  const id = crypto.randomUUID();
  localStorage.setItem("tutorSession", id);
  return id;
}

const setStatus = (s) => (statusEl.textContent = s);
const scrollToBottom = () => (log.scrollTop = log.scrollHeight);

// ---------- Mode: voice or text ----------
function setMode(next) {
  mode = next;
  localStorage.setItem("tutorMode", mode);
  document.body.dataset.mode = mode;
  document.querySelectorAll(".mode-switch button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === mode)));
  textInput.placeholder = mode === "voice" ? "Tap the mic to talk, or type here…" : "Type your answer or question…";
  if (mode === "text") {
    speech.stop();
    if (!busy) setStatus("Ready");
  }
}
document.querySelectorAll(".mode-switch button").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));

// ---------- Settings panel ----------
const settingsBtn = $("settingsBtn"), settingsPanel = $("settingsPanel"), rateValue = $("rateValue");
speech.setup({ voiceSelect: $("voiceSelect"), rateInput });

function setSettingsOpen(open) {
  settingsPanel.hidden = !open;
  settingsBtn.setAttribute("aria-expanded", String(open));
}
settingsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setSessionsOpen(false);
  setSettingsOpen(settingsPanel.hidden);
});
document.addEventListener("click", (e) => {
  if (!settingsPanel.hidden && !settingsPanel.contains(e.target)) setSettingsOpen(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!settingsPanel.hidden) {
    setSettingsOpen(false);
    settingsBtn.focus();
  } else if (speech.isBusy()) {
    speech.stop();
    setStatus("Ready");
  }
});

rateInput.value = localStorage.getItem("tutorRate") ?? rateInput.value;
handsFree.checked = localStorage.getItem("tutorHandsFree") === "true";
const showRate = () => (rateValue.textContent = `${Number(rateInput.value).toFixed(1)}×`);
showRate();
rateInput.addEventListener("input", () => {
  showRate();
  localStorage.setItem("tutorRate", rateInput.value);
});
handsFree.addEventListener("change", () => localStorage.setItem("tutorHandsFree", handsFree.checked));
$("previewVoice").addEventListener("click", () => {
  speech.stop();
  speech.speak("Hi, I'm Max. Let's work through your problems together.");
});

// ---------- Sidebar: collapsible on wide windows, slide-out drawer on narrow ones ----------
const sidebarToggle = $("sidebarToggle");
const narrowQuery = matchMedia("(max-width: 860px)");
const bodyHas = (cls) => document.body.classList.contains(cls);

function syncSidebarToggle() {
  const shown = narrowQuery.matches ? bodyHas("sidebar-open") : !bodyHas("sidebar-collapsed");
  sidebarToggle.setAttribute("aria-expanded", String(shown));
  sidebarToggle.title = shown ? "Hide study set" : "Show study set";
}
// Drawer (narrow windows only).
function setSidebarOpen(open) {
  document.body.classList.toggle("sidebar-open", open);
  syncSidebarToggle();
}
// Collapse (wide windows); remembered between visits.
function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  localStorage.setItem("tutorSidebarCollapsed", String(collapsed));
  syncSidebarToggle();
}

sidebarToggle.addEventListener("click", (e) => {
  e.stopPropagation();
  if (narrowQuery.matches) setSidebarOpen(!bodyHas("sidebar-open"));
  else setSidebarCollapsed(!bodyHas("sidebar-collapsed"));
});
// Tapping outside the open drawer closes it.
document.addEventListener("click", (e) => {
  if (narrowQuery.matches && bodyHas("sidebar-open") && !$("sidebar").contains(e.target)) setSidebarOpen(false);
});
narrowQuery.addEventListener("change", () => setSidebarOpen(false));
setSidebarCollapsed(localStorage.getItem("tutorSidebarCollapsed") === "true");

// ---------- Study set: materials, problems, topics ----------
const STATUS_ICON = { todo: "", active: "", done: "✓" }; // circles are drawn in CSS

function renderStudySet() {
  const { problems, topics, materials } = study;

  $("problemsSection").hidden = !problems.length;
  const done = problems.filter((p) => p.status === "done").length;
  $("progress").textContent = problems.length ? `${done}/${problems.length}` : "";
  $("problemList").replaceChildren(
    ...problems.map((p) => {
      const btn = el("button", { type: "button", className: "problem", title: p.title },
        el("span", { className: "status", textContent: STATUS_ICON[p.status] ?? "○", ariaLabel: p.status }),
        el("span", { className: "label", textContent: p.label }),
        el("span", { className: "title", textContent: p.title }),
        el("span", { className: "topic", textContent: p.topic }),
      );
      btn.addEventListener("click", () => {
        setSidebarOpen(false);
        startProblem(p.id);
      });
      return el("li", { className: `status-${p.status}${p.id === study.currentProblemId ? " current" : ""}` }, btn);
    }),
  );

  $("topicsSection").hidden = !topics.length;
  $("topicList").replaceChildren(
    ...topics.map((t) => {
      const chip = el("button", { type: "button", className: "chip-btn", textContent: t, title: `Teach me: ${t}` });
      chip.addEventListener("click", () => {
        setSidebarOpen(false);
        whenIdle(() => sendTurn({ topic: t }));
      });
      return chip;
    }),
  );

  $("materialsSection").hidden = !materials.length;
  $("materialsList").replaceChildren(...materials.map((m) => el("li", { title: m.name }, el("span", { className: "badge", textContent: fileIcon(m.kind) }), el("span", { className: "name", textContent: m.name }))));

  renderProblemBar();
  examsUI?.renderList();
}

function renderProblemBar() {
  const p = study.problems.find((x) => x.id === study.currentProblemId);
  $("problemBar").hidden = !p;
  if (p) $("problemBarLabel").textContent = `Problem ${p.label} · ${p.title}`;
}

function setProblemStatus(p, status) {
  p.status = status;
  postJSON("/api/problems/status", { sessionId, problemId: p.id, status }).catch(() => {});
}

function startProblem(id) {
  const p = study.problems.find((x) => x.id === id);
  if (!p) return;
  for (const other of study.problems) if (other.status === "active" && other !== p) other.status = "todo";
  if (p.status !== "done") p.status = "active";
  study.currentProblemId = p.id;
  renderStudySet();
  whenIdle(() => sendTurn({ problemId: p.id }));
}

$("visualizeBtn").addEventListener("click", () =>
  whenIdle(() => sendTurn({ text: "Can you show me an interactive simulation that helps me understand the idea behind this problem? Please don't give away the answer." })),
);

$("doneNextBtn").addEventListener("click", () => {
  const cur = study.problems.find((x) => x.id === study.currentProblemId);
  if (cur) setProblemStatus(cur, "done");
  const i = study.problems.indexOf(cur);
  const next = [...study.problems.slice(i + 1), ...study.problems.slice(0, Math.max(i, 0))].find((p) => p.status !== "done");
  if (next) return startProblem(next.id);
  study.currentProblemId = null;
  renderStudySet();
  addNote("Nice work! You've finished every problem in this set. Add more materials, or pick a topic to review.");
});

async function uploadMaterials(fileList) {
  if (uploading) return setStatus("Still reading your last upload…");
  const { files, errors } = await prepareFiles(fileList, MAX_MATERIALS);
  const side = $("materialsStatus");
  side.hidden = false;
  if (!files.length) {
    side.className = "side-status error";
    side.textContent = errors.join(" ");
    return;
  }
  uploading = true;
  side.className = "side-status working";
  side.textContent = `Reading ${files.length === 1 ? files[0].name : `${files.length} files`} and finding problems… this can take a minute.`;
  $("addMaterialsBtn").disabled = true;
  try {
    const res = await postJSON("/api/materials", { sessionId, files: forUpload(files) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
    const { summary, added, ...state } = data;
    study = state;
    showTitle(state.title);
    renderUsage(state.usage);
    renderStudySet();
    side.className = "side-status";
    side.textContent = [summary, errors.join(" ")].filter(Boolean).join(" ");
    announceMaterials(added);
  } catch (err) {
    side.className = "side-status error";
    side.textContent = err.message;
  } finally {
    uploading = false;
    $("addMaterialsBtn").disabled = false;
  }
}

function announceMaterials(added) {
  const firstTodo = study.problems.find((p) => p.status !== "done");
  if (added && firstTodo) {
    addNote(`I found ${added} problem${added === 1 ? "" : "s"}. Ready when you are.`, [
      { label: `Start problem ${firstTodo.label}`, primary: true, onClick: () => startProblem(firstTodo.id) },
    ]);
  } else if (study.topics.length) {
    addNote("I didn't find practice problems in that, but I can teach any of these topics:",
      study.topics.slice(0, 6).map((t) => ({ label: t, onClick: () => whenIdle(() => sendTurn({ topic: t })) })));
  }
}

const materialsInput = $("materialsInput");
materialsInput.accept = ACCEPT;
$("addMaterialsBtn").addEventListener("click", () => materialsInput.click());
materialsInput.addEventListener("change", () => {
  uploadMaterials([...materialsInput.files]);
  materialsInput.value = "";
});

// ---------- Usage readout (settings panel) ----------
const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
function renderUsage(u) {
  if (!u) return;
  const sent = u.input + u.cacheRead + u.cacheWrite;
  $("usageCost").textContent = `$${u.costUsd.toFixed(u.costUsd < 1 ? 3 : 2)}`;
  $("usageIn").textContent = fmtTokens(sent);
  $("usageCached").textContent = sent ? `${Math.round((u.cacheRead / sent) * 100)}%` : "0%";
  $("usageOut").textContent = fmtTokens(u.output);
}

// ---------- Chat log ----------
function addNote(text, actions = []) {
  const node = el("div", { className: "msg note" }, el("p", { textContent: text }));
  if (actions.length) {
    node.append(el("div", { className: "actions" }, ...actions.map((a) => {
      const b = el("button", { type: "button", className: a.primary ? "primary" : "", textContent: a.label });
      b.addEventListener("click", a.onClick);
      return b;
    })));
  }
  log.append(node);
  scrollToBottom();
}

function showWelcome() {
  const node = el("div", { className: "welcome" },
    el("h2", { textContent: "What are we studying today?" }),
    el("p", { textContent: "Add your notes, a practice exam, or a problem set. I'll pull out each problem and we'll work through them together, step by step." }),
  );
  const upload = el("button", { type: "button", className: "primary", textContent: "Add study materials" });
  upload.addEventListener("click", () => materialsInput.click());
  node.append(el("div", { className: "actions" }, upload), el("p", { className: "muted", textContent: "Or just ask a question below." }));
  log.append(node);
}

function addUserTurn({ text, problem, topic, files = [] }) {
  if (problem) {
    const card = el("div", { className: "msg problem-card" },
      el("div", { className: "problem-head", textContent: `Problem ${problem.label} · ${problem.title}` }));
    const body = el("div", { className: "rich" });
    body.innerHTML = renderMarkdown(problem.statement);
    card.append(body);
    log.append(card);
  }
  if (topic) log.append(el("div", { className: "msg user", textContent: `Teach me: ${topic}` }));
  if (text || files.length) {
    const node = el("div", { className: "msg user" });
    if (files.length) {
      node.append(el("div", { className: "files" }, ...files.map((f) => {
        if (!f.previewUrl) return el("span", { className: "file" }, el("span", { className: "badge", textContent: fileIcon(f.kind) }), f.name);
        const img = el("img", { src: f.previewUrl, alt: f.name, title: f.name });
        img.addEventListener("click", () => window.open(f.previewUrl, "_blank"));
        return img;
      })));
    }
    if (text && hasMath(text)) node.append(Object.assign(el("span", { className: "math-text" }), { innerHTML: renderMathText(text) }));
    else if (text) node.append(document.createTextNode(text));
    log.append(node);
  }
  scrollToBottom();
}

function addTutorTurn(initial = "") {
  const body = el("div", { className: "rich" });
  const node = el("div", { className: "msg tutor" }, el("div", { className: "avatar", textContent: "M", ariaHidden: "true" }), body);
  log.append(node);
  let raw = initial, frame = 0;
  const render = () => {
    frame = 0;
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    body.innerHTML = renderRich(raw) || `<span class="typing"><i></i><i></i><i></i></span>`;
    if (nearBottom) scrollToBottom();
  };
  render();
  if (initial) hydrateSims(body); // a finished reply loaded from history
  return {
    node,
    get text() { return raw; },
    append(t) {
      raw += t;
      frame ||= requestAnimationFrame(render);
    },
    // The reply is complete: render once more and start any simulations. (Not during streaming,
    // because re-rendering would restart them on every new word.)
    finish() {
      if (frame) cancelAnimationFrame(frame);
      render();
      hydrateSims(body);
    },
  };
}

// ---------- Talking to the backend ----------
function whenIdle(fn) {
  if (!busy) return fn();
  abortReply();
  const wait = () => (busy ? setTimeout(wait, 50) : setTimeout(fn, 150)); // let the server release the session
  wait();
}

function abortReply() {
  controller?.abort();
  speech.stop();
}

async function sendTurn({ text = "", problemId = null, topic = null } = {}) {
  if (busy) return;
  busy = true;
  speech.stop();
  if (listening) abortListening();
  const files = attachments;
  attachments = [];
  renderTray();

  const problem = problemId ? study.problems.find((p) => p.id === problemId) : null;
  addUserTurn({ text, problem, topic, files });
  const tutor = addTutorTurn();
  setStatus("Thinking…");
  const voice = mode === "voice";
  listenAfterReply = voice;
  const spoken = voice ? new speech.SpokenStream() : null;
  controller = new AbortController();

  try {
    const res = await postJSON("/api/chat", { sessionId, mode, message: text, problemId, topic, attachments: forUpload(files) }, controller.signal);
    if (!res.ok) {
      const { error } = await res.json().catch(() => ({}));
      throw new Error(error || `Server error ${res.status}`);
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let idx;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const event = raw.match(/^event: (.*)$/m)?.[1];
        const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? "{}");
        if (event === "delta") {
          if (voice && !tutor.text) setStatus("Speaking… (tap the mic or press Esc to interrupt)");
          tutor.append(data.text);
          spoken?.feed(data.text);
        } else if (event === "done") {
          if (data.currentProblemId) study.currentProblemId = data.currentProblemId;
          renderUsage(data.usage?.session);
          if (data.title) showTitle(data.title);
        } else if (event === "error") {
          throw new Error(data.error);
        }
      }
    }
    spoken?.end();
    tutor.finish();
    if (!voice) setStatus("Ready");
  } catch (err) {
    if (err.name === "AbortError") {
      tutor.append(tutor.text ? " …" : "_(interrupted)_");
      tutor.finish();
    } else {
      speech.stop();
      tutor.node.remove();
      addNote(`Something went wrong: ${err.message}`);
      setStatus("Ready");
      // Give back the files so the student can retry without re-attaching.
      if (files.length && !attachments.length) {
        attachments = files;
        renderTray();
      }
    }
  } finally {
    busy = false;
    controller = null;
    renderStudySet();
    if (!speech.isBusy()) onSpeechIdle();
  }
}

function onSpeechIdle() {
  if (busy) return;
  if (!listening) setStatus("Ready");
  if (handsFree.checked && listenAfterReply && mode === "voice") startListening();
  listenAfterReply = false;
}
speech.onIdle(onSpeechIdle);

textForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = textInput.value.trim();
  if (!text && !attachments.length) return;
  textInput.value = "";
  autosize();
  mathEditor.close({ focusText: false });
  whenIdle(() => sendTurn({ text }));
});

// The message box grows to fit what you type (CSS caps it at ~8 lines, then it scrolls).
function autosize() {
  textInput.style.height = "auto";
  textInput.style.height = `${textInput.scrollHeight}px`;
  updateMathPreview();
}
textInput.addEventListener("input", autosize);

// Live preview above the box whenever the message contains math ($…$).
const mathPreview = $("mathPreview");
function updateMathPreview() {
  const show = hasMath(textInput.value);
  mathPreview.hidden = !show;
  if (show) mathPreview.innerHTML = renderMathText(textInput.value);
}

const mathEditor = setupMathInput({ button: $("mathBtn"), panel: $("mathPanel"), textarea: textInput, onChange: autosize });

// ---------- Practice exams ----------
examsUI = setupExams({
  getSessionId: () => sessionId,
  getStudy: () => study,
  mathPanelTemplate: $("mathPanel"),
  onUsage: renderUsage,
  onShow: () => {
    abortListening();
    mathEditor.close({ focusText: false });
    setSidebarOpen(false);
  },
  // "Go over this with the tutor" from exam results: it's now a regular problem in the list.
  onReview: (problemId, state) => {
    study = state;
    renderStudySet();
    startProblem(problemId);
  },
});
// Clicking a problem or topic in the sidebar returns to the chat.
$("problemList").addEventListener("click", () => examsUI.close(), true);
$("topicList").addEventListener("click", () => examsUI.close(), true);

// Enter sends; Shift+Enter adds a new line. Ignore Enter while an input method is composing text.
textInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    textForm.requestSubmit();
  }
});

// ---------- Speech-to-text ----------
// Two engines:
//  - "whisper" (default): OpenAI's open-source Whisper model running locally in the browser. Private, free,
//    works in any modern browser with a microphone. Downloads the model once (~80 MB).
//  - "browser": the browser's built-in Web Speech API (Chrome sends audio to Google). Shows words live,
//    but only works in some browsers and networks.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const sttSelect = $("sttEngine");
let sttEngine = localStorage.getItem("tutorSttEngine") || "whisper";
if (sttEngine === "browser" && !SR) sttEngine = "whisper";
sttSelect.value = sttEngine;
sttSelect.querySelector('option[value="browser"]').disabled = !SR;
sttSelect.addEventListener("change", () => {
  abortListening();
  sttEngine = sttSelect.value;
  localStorage.setItem("tutorSttEngine", sttEngine);
  updateVoiceBanner();
});

let listening = false; // mic is on
let transcribing = false; // audio captured, turning it into text

// Plain-language fixes for each kind of microphone failure.
const MIC_HELP = {
  blocked:
    "Microphone blocked. Click the icon at the left of the address bar and allow the microphone. " +
    "On a Mac, also check System Settings → Privacy & Security → Microphone and turn on your browser, then restart it.",
  missing: "No microphone found. Check System Settings → Sound → Input and pick your microphone.",
  busy: "Your microphone is in use by another app (Zoom, FaceTime, …) or isn't responding. Close it and try again.",
  noSpeech: "Didn't hear anything. Tap the mic and start talking.",
};
const BROWSER_STT_ERRORS = {
  "not-allowed": MIC_HELP.blocked,
  "audio-capture": MIC_HELP.missing,
  "no-speech": MIC_HELP.noSpeech,
  "service-not-allowed": "Speech recognition is turned off. In Safari, turn on Dictation in System Settings → Keyboard.",
  network: "The browser's speech service couldn't be reached. Switch Speech recognition to On-device in ⚙️ Settings.",
  "language-not-supported": "Your browser doesn't support English speech recognition.",
};
const RECORDER_ERRORS = {
  NotAllowedError: MIC_HELP.blocked,
  SecurityError: MIC_HELP.blocked,
  NotFoundError: MIC_HELP.missing,
  OverconstrainedError: MIC_HELP.missing,
  NotReadableError: MIC_HELP.busy,
  AbortError: MIC_HELP.busy,
};

function micFailed(message) {
  setStatus(message);
  handsFree.checked = false; // don't keep retrying a broken mic
  localStorage.setItem("tutorHandsFree", "false");
}

function setMicState(state) {
  listening = state === "listening";
  transcribing = state === "transcribing";
  micBtn.classList.toggle("listening", listening);
  micBtn.classList.toggle("transcribing", transcribing);
  micBtn.setAttribute("aria-label", listening ? "Stop talking" : "Start talking");
  if (!listening) micBtn.style.setProperty("--level", 0);
}

// Same handling for both engines once we have text.
function handleTranscript(text) {
  if (!text) {
    setStatus(MIC_HELP.noSpeech);
    return;
  }
  if (mode === "voice") {
    whenIdle(() => sendTurn({ text }));
  } else {
    // In text mode, dictation fills the box so you can edit before sending.
    textInput.value = textInput.value ? `${textInput.value} ${text}` : text;
    autosize();
    textInput.focus();
    setStatus("Ready");
  }
}

// --- Engine 1: on-device Whisper ---
let recorder = null;
stt.onProgress((fraction) => {
  if (!listening && !transcribing) return;
  if (fraction < 1) setStatus(`Downloading the speech model (one time only)… ${Math.round(fraction * 100)}%`);
  else setStatus(listening ? "Listening… (tap the mic when you're done)" : "Transcribing…");
});

async function startWhisper() {
  setMicState("listening");
  setStatus("Starting the microphone…");
  recorder = new Recorder({
    onLevel: (level) => micBtn.style.setProperty("--level", level.toFixed(2)),
    onSilence: () => stopListening(),
  });
  try {
    await recorder.start();
  } catch (err) {
    console.warn("Microphone error:", err);
    recorder = null;
    setMicState("idle");
    return micFailed(RECORDER_ERRORS[err.name] ?? `Couldn't use the microphone (${err.name || err.message}).`);
  }
  setStatus(stt.isReady() ? "Listening… (tap the mic when you're done)" : "Listening… (getting the speech model ready)");
  stt.preload(); // load the model while you talk
}

async function stopWhisper() {
  const r = recorder;
  recorder = null;
  if (!r) return;
  setMicState("transcribing");
  setStatus("Transcribing…");
  try {
    const { audio, heardSpeech } = await r.stop();
    if (!heardSpeech) {
      setMicState("idle");
      return setStatus(MIC_HELP.noSpeech);
    }
    const text = await stt.transcribe(audio);
    setMicState("idle");
    handleTranscript(text);
  } catch (err) {
    console.error("Transcription failed:", err);
    setMicState("idle");
    setStatus(`Couldn't turn that into text: ${err.message}. Check your internet connection the first time (the model has to download).`);
  }
}

// --- Engine 2: the browser's built-in recognition ---
let recognition = null;
let finalTranscript = "";
let interimEl = null;

if (SR) {
  recognition = new SR();
  recognition.lang = "en-US";
  recognition.interimResults = true;
  recognition.continuous = false; // stops automatically after a pause

  recognition.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalTranscript += r[0].transcript;
      else interim += r[0].transcript;
    }
    interimEl ??= el("div", { className: "msg user interim" });
    if (!interimEl.isConnected) log.append(interimEl);
    interimEl.textContent = (finalTranscript + interim).trim();
    scrollToBottom();
  };

  recognition.onerror = (e) => {
    console.warn("Speech recognition error:", e.error, e.message);
    if (e.error === "aborted") return;
    const message = BROWSER_STT_ERRORS[e.error] ?? `Voice input error: ${e.error}. Try On-device recognition in ⚙️ Settings.`;
    if (e.error === "no-speech") setStatus(message);
    else micFailed(message);
  };

  recognition.onend = () => {
    setMicState("idle");
    const text = finalTranscript.trim();
    interimEl?.remove();
    interimEl = null;
    finalTranscript = "";
    if (text) handleTranscript(text);
    else if (statusEl.textContent.startsWith("Listening")) setStatus("Ready");
  };
}

function startBrowserRecognition() {
  finalTranscript = "";
  try {
    recognition.start();
    setMicState("listening");
    setStatus("Listening…");
  } catch (err) {
    // Usually "already started": the previous session hadn't fully stopped yet.
    console.warn("Couldn't start speech recognition:", err);
    recognition.abort();
    setStatus("The mic was still busy. Tap it again.");
  }
}

// --- Shared controls ---
function startListening() {
  if (listening || transcribing) return;
  speech.stop(); // never transcribe the tutor's own voice
  if (sttEngine === "browser" && recognition) startBrowserRecognition();
  else if (canRecord) startWhisper();
  else setStatus("This browser can't record audio. Use Chrome, Edge, or Safari, or type instead.");
}

function stopListening() {
  if (!listening) return;
  if (recorder) stopWhisper();
  else recognition?.stop();
}

function abortListening() {
  if (recorder) {
    recorder.cancel();
    recorder = null;
  }
  if (listening && sttEngine === "browser") recognition?.abort();
  setMicState("idle");
}

micBtn.addEventListener("click", () => {
  if (listening) return stopListening();
  if (transcribing) return;
  if (busy) abortReply(); // barge-in: interrupt the tutor mid-answer
  startListening();
});

// Explain up front when voice input can't work here.
function updateVoiceBanner() {
  const banner = $("unsupported");
  const builtInBroken = navigator.brave ? "Brave" : /Electron|\bCode\//.test(navigator.userAgent) ? "this built-in browser" : null;
  let message = "";
  if (!canRecord && !SR) message = "Voice input isn't available in this browser. Use Chrome, Edge, or Safari. You can still type.";
  else if (sttEngine === "browser" && builtInBroken) {
    message = `The browser's built-in speech recognition doesn't work in ${builtInBroken}. Switch to On-device in ⚙️ Settings.`;
  }
  banner.textContent = message;
  banner.hidden = !message;
  micBtn.disabled = !canRecord && !SR;
}
updateVoiceBanner();

// ---------- Attachments for the next message ("your work") ----------
const tray = $("tray"), fileInput = $("fileInput");
fileInput.accept = ACCEPT;

async function addAttachments(fileList) {
  const room = MAX_ATTACHMENTS - attachments.length;
  if (room <= 0) return setStatus(`You can attach up to ${MAX_ATTACHMENTS} files per message.`);
  const { files, errors } = await prepareFiles(fileList, room);
  attachments.push(...files);
  renderTray();
  if (errors.length) setStatus(errors.join(" "));
}

function renderTray() {
  tray.hidden = !attachments.length;
  tray.replaceChildren(...attachments.map((a, i) => {
    const thumb = a.previewUrl ? el("img", { src: a.previewUrl, alt: "" }) : el("div", { className: "icon", textContent: fileIcon(a.kind) });
    const remove = el("button", { type: "button", textContent: "✕", ariaLabel: `Remove ${a.name}` });
    remove.addEventListener("click", () => {
      attachments.splice(i, 1);
      renderTray();
    });
    return el("div", { className: "chip" }, thumb, el("span", { textContent: a.name, title: a.name }), remove);
  }));
  if (attachments.length && !busy && !listening) setStatus("Attached. Ask your question by voice or text.");
}

$("attachBtn").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  addAttachments([...fileInput.files]);
  fileInput.value = "";
});

// Paste a screenshot straight from the clipboard (Cmd/Ctrl+V).
document.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.length) return;
  e.preventDefault();
  addAttachments(files);
});

// Drag and drop: on the sidebar = study materials; on the chat = attach to message.
const sidebar = $("sidebar"), mainPane = $("mainPane");
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer?.types?.includes("Files");
const clearDrag = () => {
  dragDepth = 0;
  document.body.classList.remove("dragging");
  sidebar.classList.remove("drop-hover");
  mainPane.classList.remove("drop-hover");
};
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  document.body.classList.add("dragging");
});
window.addEventListener("dragleave", (e) => {
  if (hasFiles(e) && --dragDepth <= 0) clearDrag();
});
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const overSidebar = sidebar.contains(e.target);
  sidebar.classList.toggle("drop-hover", overSidebar);
  mainPane.classList.toggle("drop-hover", !overSidebar);
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const toMaterials = sidebar.contains(e.target);
  clearDrag();
  const files = [...e.dataTransfer.files];
  if (toMaterials) uploadMaterials(files);
  else addAttachments(files);
});

// ---------- Sessions: switch, create, rename, delete ----------
const sessionsBtn = $("sessionsBtn"), sessionsPanel = $("sessionsPanel"), sessionList = $("sessionList");
const ZERO_USAGE = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: 0 };
const ICONS = {
  pencil: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>',
};

function showTitle(title) {
  $("sessionTitle").textContent = title || "New session";
  document.title = title && title !== "New session" ? `${title} · Study Tutor` : "Study Tutor";
}

function relativeTime(iso) {
  if (!iso) return "";
  const then = new Date(iso), mins = (Date.now() - then) / 60000;
  if (mins < 1) return "just now";
  if (mins < 60) return `${Math.floor(mins)} min ago`;
  if (mins < 24 * 60 && then.getDate() === new Date().getDate()) return `${Math.floor(mins / 60)} h ago`;
  if (mins < 48 * 60) return "yesterday";
  return then.toLocaleDateString(undefined, { month: "short", day: "numeric", year: then.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

// Reset everything on screen that belongs to one session.
function clearSessionUI() {
  examsUI?.reset();
  abortReply();
  abortListening();
  attachments = [];
  renderTray();
  $("materialsStatus").hidden = true;
  textInput.value = "";
  autosize();
  log.replaceChildren();
  study = { subject: "", materials: [], problems: [], topics: [], currentProblemId: null };
  renderStudySet();
  renderUsage(ZERO_USAGE);
  setStatus("Ready");
}

async function openSession(id) {
  clearSessionUI();
  sessionId = id;
  localStorage.setItem("tutorSession", id);
  try {
    const res = await fetch(`/api/session/${id}`);
    const { transcript = [], ...state } = await res.json();
    if (id !== sessionId) return; // switched again while loading
    study = state;
    showTitle(state.title);
    renderUsage(state.usage);
    renderStudySet();
    if (!transcript.length) return showWelcome();
    for (const t of transcript) {
      if (t.role === "assistant") addTutorTurn(t.text);
      else {
        addUserTurn({
          text: t.text,
          problem: study.problems.find((p) => p.id === t.problemId),
          topic: t.topic,
          files: (t.files ?? []).map((name) => ({ name, kind: "file" })),
        });
      }
    }
    scrollToBottom();
  } catch {
    showWelcome();
  }
}

function startNewSession() {
  clearSessionUI();
  sessionId = newSessionId(); // the old session stays saved and appears in the Sessions list
  showTitle("New session");
  showWelcome();
  setSessionsOpen(false);
  textInput.focus();
}

function setSessionsOpen(open) {
  sessionsPanel.hidden = !open;
  sessionsBtn.setAttribute("aria-expanded", String(open));
  if (open) loadSessionList();
}

async function loadSessionList() {
  sessionList.replaceChildren(el("li", { className: "session-empty", textContent: "Loading…" }));
  try {
    renderSessionList(await (await fetch("/api/sessions")).json());
  } catch {
    sessionList.replaceChildren(el("li", { className: "session-empty", textContent: "Couldn't load your sessions." }));
  }
}

function renderSessionList(list) {
  if (!list.length) {
    sessionList.replaceChildren(el("li", { className: "session-empty", textContent: "No saved sessions yet. A session is saved once you add materials or send a message." }));
    return;
  }
  sessionList.replaceChildren(...list.map((s) => {
    const meta = [
      s.subject && s.subject !== s.title ? s.subject : "",
      s.problems.total ? `${s.problems.done}/${s.problems.total} problems done` : s.turns ? `${s.turns} message${s.turns === 1 ? "" : "s"}` : "",
      relativeTime(s.updatedAt),
    ].filter(Boolean).join(" · ");
    const titleEl = el("span", { className: "session-title", textContent: s.title });
    const open = el("button", { type: "button", className: "session-open", title: `Open "${s.title}"` }, titleEl, el("span", { className: "session-meta", textContent: meta }));
    open.addEventListener("click", () => {
      setSessionsOpen(false);
      if (s.id !== sessionId) openSession(s.id);
    });

    const rename = el("button", { type: "button", className: "session-action", title: "Rename", ariaLabel: `Rename ${s.title}` });
    rename.innerHTML = ICONS.pencil;
    rename.addEventListener("click", (e) => {
      e.stopPropagation();
      const input = el("input", { type: "text", className: "session-rename", value: s.title, maxLength: 80, ariaLabel: "Session name" });
      titleEl.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        if (save && input.value.trim() !== s.title) {
          const res = await fetch(`/api/sessions/${s.id}`, {
            method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: input.value }),
          });
          if (res.ok && s.id === sessionId) showTitle((await res.json()).title);
        }
        loadSessionList();
      };
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation(); // keep Enter/Escape inside the rename box
        if (ev.key === "Enter") finish(true);
        if (ev.key === "Escape") finish(false);
      });
      input.addEventListener("click", (ev) => ev.stopPropagation());
      input.addEventListener("blur", () => finish(true));
    });

    const del = el("button", { type: "button", className: "session-action danger", title: "Delete", ariaLabel: `Delete ${s.title}` });
    del.innerHTML = ICONS.trash;
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!confirm(`Delete "${s.title}"?\n\nIts conversation, problems, and uploaded files will be permanently removed.`)) return;
      const res = await fetch(`/api/sessions/${s.id}`, { method: "DELETE" });
      if (!res.ok) return alert((await res.json().catch(() => ({}))).error || "Couldn't delete that session.");
      if (s.id === sessionId) startNewSession();
      loadSessionList();
    });

    return el("li", { className: `session-row${s.id === sessionId ? " current" : ""}` }, open, el("div", { className: "session-actions" }, rename, del));
  }));
}

sessionsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setSettingsOpen(false);
  setSessionsOpen(sessionsPanel.hidden);
});
$("newSessionBtn").addEventListener("click", startNewSession);
$("newSessionBtn2").addEventListener("click", startNewSession);
document.addEventListener("click", (e) => {
  if (!sessionsPanel.hidden && !sessionsPanel.contains(e.target)) setSessionsOpen(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !sessionsPanel.hidden) {
    setSessionsOpen(false);
    sessionsBtn.focus();
  }
});

// ---------- Startup: reopen the last session ----------
setMode(mode);
openSession(sessionId);
