import { renderMarkdown, renderMathText } from "./render.js";
import { setupMathInput } from "./mathinput.js";

/**
 * Practice exams: build one from past exams, take it (optionally timed), get it graded.
 * The exam screens replace the chat in the main pane while open (body[data-view="exam"]).
 */

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const html = (tag, props, markup) => Object.assign(el(tag, props), { innerHTML: markup });
const postJSON = (url, body) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const fmtClock = (ms) => {
  const s = Math.max(0, Math.round(Math.abs(ms) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const totalPoints = (exam) => exam.problems.reduce((s, p) => s + p.points, 0);
const VERDICT = { correct: "Correct", partial: "Partial credit", incorrect: "Incorrect", blank: "Not answered" };
const LIKELIHOOD = { high: "Very likely", medium: "Likely", low: "Possible" };

async function readSSE(res, onEvent) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf("\n\n")) !== -1) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = raw.match(/^event: (.*)$/m)?.[1];
      const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? "{}");
      onEvent(event, data);
    }
  }
}

/**
 * @param {{
 *   getSessionId: () => string,
 *   getStudy: () => object,
 *   mathPanelTemplate: HTMLElement,
 *   onUsage: (usage) => void,
 *   onReview: (problemId: string, state: object) => void,
 *   onShow: () => void,      // called when the exam view opens (pause chat things)
 * }} deps
 */
export function setupExams(deps) {
  const view = $("examView");
  const listEl = $("examList");
  const dialog = $("examDialog");
  let openId = null; // exam shown in the main pane
  let building = null; // { done, total, stage } while an exam is being built
  let tick = null; // timer interval
  let saveTimer = null;
  let answers = {}; // current attempt's answers (also autosaved to the server)

  // A second formula editor for the answer boxes, docked at the bottom of the exam view.
  const mathPanel = deps.mathPanelTemplate.cloneNode(true);
  mathPanel.id = "examMathPanel";
  mathPanel.hidden = true;
  mathPanel.classList.add("exam-math");
  mathPanel.querySelector(".math-field-holder").replaceChildren();
  const math = setupMathInput({ panel: mathPanel });

  const exams = () => deps.getStudy().exams ?? [];
  const findExam = (id) => exams().find((x) => x.id === id);
  function upsert(exam) {
    const study = deps.getStudy();
    study.exams ??= [];
    const i = study.exams.findIndex((x) => x.id === exam.id);
    if (i === -1) study.exams.push(exam);
    else study.exams[i] = exam;
  }

  // ---------- Sidebar list ----------
  function renderList() {
    const study = deps.getStudy();
    $("examsSection").hidden = !study.materials?.length;
    const rows = exams().map((x) => {
      let meta;
      if (x.status === "graded") {
        const r = x.attempt.result;
        meta = `Scored ${r.score}/${r.max} (${Math.round((100 * r.score) / r.max)}%)`;
      } else if (x.status === "in_progress") meta = "In progress";
      else meta = `${x.problems.length} problems · ${x.minutes} min · not started`;
      const btn = el("button", { type: "button", className: "exam-row" }, el("span", { className: "exam-row-title", textContent: x.title }), el("span", { className: "exam-row-meta", textContent: meta }));
      btn.addEventListener("click", () => open(x.id));
      return el("li", { className: x.id === openId ? "current" : "" }, btn);
    });
    if (building) {
      const label = !building.blueprint ? "Looking for patterns…" : `Writing and checking… ${building.checked ?? 0}/${building.total}`;
      const btn = el("button", { type: "button", className: "exam-row" }, el("span", { className: "exam-row-title", textContent: "New practice exam" }), el("span", { className: "exam-row-meta working", textContent: label }));
      btn.addEventListener("click", () => showBuilding());
      rows.push(el("li", {}, btn));
    }
    listEl.replaceChildren(...rows);
    $("createExamBtn").disabled = Boolean(building);
  }

  // ---------- Create dialog ----------
  function openDialog() {
    const { materials = [] } = deps.getStudy();
    const box = $("examSources");
    box.replaceChildren(
      el("legend", { textContent: "Past exams to learn from" }),
      ...materials.map((m) =>
        el("label", { className: "source-row" },
          el("input", { type: "checkbox", value: String(m.index), checked: m.type === "exam" }),
          el("span", { textContent: m.name }),
          m.type === "exam" ? el("span", { className: "badge", textContent: "EXAM" }) : null,
        ),
      ),
    );
    if (!materials.some((m) => m.type === "exam")) {
      box.append(el("p", { className: "muted small", textContent: "None of your uploads looked like an exam. Pick the ones that are, or upload past exams first." }));
    }
    dialog.showModal();
  }

  $("createExamBtn").addEventListener("click", openDialog);
  $("examForm").addEventListener("submit", (e) => {
    if (e.submitter?.value !== "create") return; // Cancel just closes the dialog
    const picked = [...$("examSources").querySelectorAll("input:checked")].map((i) => Number(i.value));
    if (!picked.length) {
      e.preventDefault();
      $("examSourcesError").hidden = false;
      return;
    }
    $("examSourcesError").hidden = true;
    build(picked, $("examUseNotes").checked);
  });

  // ---------- Building ----------
  function showBuilding() {
    if (!building) return;
    openView(null);
    const step = (label, state, detail = "") =>
      el("li", { className: `build-step ${state}` }, el("span", { className: "step-icon" }), el("span", { textContent: label }), detail ? el("span", { className: "muted", textContent: detail }) : null);
    const { written = 0, checked = 0, total = 0, blueprint } = building;
    // Problems are written and checked in parallel, so each step tracks its own count.
    const steps = [
      blueprint ? "done" : "active",
      !blueprint ? "todo" : written >= total ? "done" : "active",
      !blueprint || (!written && !checked) ? "todo" : checked >= total ? "done" : "active",
    ];
    const state = (i) => steps[i];
    view.replaceChildren(
      el("div", { className: "exam-page" },
        el("div", { className: "exam-hero" },
          el("p", { className: "eyebrow", textContent: "Building your practice exam" }),
          el("h2", { textContent: blueprint?.title ?? "Studying your past exams…" }),
          blueprint ? el("p", { textContent: blueprint.summary }) : el("p", { className: "muted", textContent: "This usually takes under a minute. You can keep studying while it works; it'll appear under Practice exams." }),
        ),
        el("ol", { className: "build-steps card" },
          step("Look for patterns across your exams", state(0)),
          step("Write new problems in the same style", state(1), total ? `${Math.min(written, total)}/${total}` : ""),
          step("Double-check every answer with an independent solve", state(2), total && (written || checked) ? `${checked}/${total}` : ""),
        ),
      ),
    );
  }

  async function build(materialIndexes, useNotes) {
    building = { stage: "analyze", written: 0, checked: 0, total: 0 };
    renderList();
    showBuilding();
    const sessionAtStart = deps.getSessionId();
    try {
      const res = await postJSON("/api/exams", { sessionId: sessionAtStart, materialIndexes, useNotes });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Server error ${res.status}`);
      let built = null;
      await readSSE(res, (event, data) => {
        if (event === "progress") {
          if (deps.getSessionId() !== sessionAtStart) return; // switched sessions; keep the new one's sidebar clean
          if (data.stage === "blueprint") building = { ...building, stage: "write", blueprint: data.blueprint, total: data.blueprint.plan.length };
          else if (data.stage === "write") building = { ...building, written: data.done };
          else if (data.stage === "verify") building = { ...building, checked: data.done };
          renderList();
          if (openId === null && document.body.dataset.view === "exam") showBuilding();
        } else if (event === "done") {
          built = data.exam;
          deps.onUsage(data.usage);
        } else if (event === "error") throw new Error(data.error);
      });
      if (deps.getSessionId() !== sessionAtStart) return; // user switched sessions; it's saved in the other one
      building = null;
      if (!built) throw new Error("The connection closed before the exam was ready. Check Practice exams in a moment.");
      upsert(built);
      renderList();
      if (document.body.dataset.view === "exam" && openId === null) open(built.id);
    } catch (err) {
      if (deps.getSessionId() !== sessionAtStart) return;
      building = null;
      renderList();
      if (document.body.dataset.view === "exam" && openId === null) {
        view.replaceChildren(el("div", { className: "exam-page" }, el("div", { className: "card error-card" }, el("h3", { textContent: "Couldn't build the practice exam" }), el("p", { textContent: err.message }))));
      }
    }
  }

  // ---------- View switching ----------
  function openView(id) {
    stopTimer();
    math.close({ focusText: false });
    openId = id;
    document.body.dataset.view = "exam";
    deps.onShow();
    renderList();
    view.scrollTop = 0;
  }

  function close() {
    if (document.body.dataset.view !== "exam") return;
    flushSave();
    stopTimer();
    math.close({ focusText: false });
    openId = null;
    delete document.body.dataset.view;
    renderList();
  }

  function open(id) {
    const exam = findExam(id);
    if (!exam) return;
    openView(id);
    if (exam.status === "graded") renderGraded(exam);
    else if (exam.status === "in_progress") renderTaking(exam);
    else renderReady(exam);
  }

  const backButton = () => {
    const b = el("button", { type: "button", className: "link-btn", textContent: "‹ Back to chat" });
    b.addEventListener("click", close);
    return b;
  };

  // ---------- Before starting: the prediction report ----------
  function renderReady(exam) {
    const topicRows = exam.topics.map((t) => {
      const of = exam.sourceNames.length;
      const dots = el("span", { className: "dots", title: `On ${t.exams_with_topic} of ${of} exams` },
        ...Array.from({ length: of }, (_, i) => el("i", { className: i < t.exams_with_topic ? "on" : "" })));
      return el("tr", {},
        el("td", { className: "topic-name", textContent: t.topic }),
        el("td", {}, dots, el("span", { className: "muted small", textContent: ` ${t.exams_with_topic} of ${of}` })),
        el("td", {}, el("span", { className: `chip ${t.likelihood}`, textContent: LIKELIHOOD[t.likelihood] ?? t.likelihood })),
        el("td", { className: "muted small", textContent: t.how_tested }),
      );
    });

    const timed = el("input", { type: "checkbox", className: "switch", checked: true, id: "examTimed", role: "switch" });
    const minutes = el("input", { type: "number", min: 5, max: 600, value: exam.minutes || 50, className: "minutes-input", ariaLabel: "Time limit in minutes" });
    timed.addEventListener("change", () => (minutes.disabled = !timed.checked));
    const start = el("button", { type: "button", className: "primary big", textContent: "Start exam" });
    start.addEventListener("click", async () => {
      start.disabled = true;
      const res = await postJSON(`/api/exams/${exam.id}/start`, { sessionId: deps.getSessionId(), timerMinutes: timed.checked ? Number(minutes.value) : null });
      const updated = await res.json();
      if (!res.ok) return alert(updated.error);
      upsert(updated);
      open(updated.id);
    });
    const del = el("button", { type: "button", className: "link-btn danger", textContent: "Delete this practice exam" });
    del.addEventListener("click", () => remove(exam));

    view.replaceChildren(
      el("div", { className: "exam-page" },
        backButton(),
        el("div", { className: "exam-hero" },
          el("p", { className: "eyebrow", textContent: `Predicted from ${exam.sourceNames.length} past exam${exam.sourceNames.length === 1 ? "" : "s"}` }),
          el("h2", { textContent: exam.title }),
          el("p", { textContent: exam.summary }),
        ),
        el("section", { className: "card" },
          el("h3", { textContent: "What's likely on your next exam" }),
          el("table", { className: "topic-table" },
            el("thead", {}, el("tr", {}, el("th", { textContent: "Topic" }), el("th", { textContent: "Past exams" }), el("th", { textContent: "Chance" }), el("th", { textContent: "Usually tested as" }))),
            el("tbody", {}, ...topicRows),
          ),
          el("p", { className: "fineprint", textContent: `Based on patterns in ${exam.sourceNames.join(", ")}. This is a prediction, not knowledge of the real exam, so review everything your course covered.` }),
        ),
        el("section", { className: "card start-card" },
          el("div", {},
            el("h3", { textContent: `${exam.problems.length} problems · ${totalPoints(exam)} points` }),
            el("p", { className: "muted small", textContent: `Every answer key was double-checked by an independent solve.${exam.dropped ? ` ${exam.dropped} problem${exam.dropped === 1 ? " was" : "s were"} dropped because the check failed.` : ""} No hints during the exam. Write your work; partial credit is given.` }),
          ),
          el("div", { className: "start-controls" },
            el("label", { className: "timer-toggle" }, timed, el("span", { textContent: "Timed" }), minutes, el("span", { className: "muted", textContent: "min" })),
            start,
          ),
        ),
        el("ol", { className: "preview-list" }, ...exam.problems.map((p) => el("li", {}, el("strong", { textContent: p.title }), el("span", { className: "muted small", textContent: ` · ${p.topic} · ${p.points} pts` })))),
        del,
      ),
    );
  }

  // ---------- Taking the exam ----------
  function stopTimer() {
    clearInterval(tick);
    tick = null;
  }

  function scheduleSave(examId) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(examId), 1200);
  }
  function save(examId) {
    saveTimer = null;
    return postJSON(`/api/exams/${examId}/answers`, { sessionId: deps.getSessionId(), answers }).catch(() => {});
  }
  function flushSave() {
    if (saveTimer && openId) {
      clearTimeout(saveTimer);
      save(openId);
    }
  }

  function renderTaking(exam) {
    // Share one object with the exam so leaving and reopening shows the latest answers.
    answers = exam.attempt.answers ??= {};
    const startedAt = new Date(exam.attempt.startedAt).getTime();
    const limitMs = exam.attempt.timerMinutes ? exam.attempt.timerMinutes * 60000 : null;
    const clock = el("span", { className: "exam-clock" });
    const updateClock = () => {
      const elapsed = Date.now() - startedAt;
      if (limitMs) {
        const left = limitMs - elapsed;
        clock.textContent = left >= 0 ? `${fmtClock(left)} left` : `${fmtClock(left)} over time`;
        clock.className = `exam-clock${left < 0 ? " over" : left < 5 * 60000 ? " low" : ""}`;
      } else {
        clock.textContent = `${fmtClock(elapsed)} elapsed`;
      }
    };
    updateClock();
    tick = setInterval(updateClock, 1000);

    const submit = el("button", { type: "button", className: "primary", textContent: "Submit exam" });
    const saveExit = el("button", { type: "button", textContent: "Save & exit" });
    saveExit.addEventListener("click", close);

    const cards = exam.problems.map((p, i) => {
      const box = el("textarea", { className: "answer-box", rows: 4, placeholder: "Show your work and final answer. Use f(x) or Option+= for formulas.", value: answers[p.id] ?? "" });
      const preview = el("div", { className: "answer-preview", hidden: true });
      const fx = el("button", { type: "button", className: "icon-btn math-btn", title: "Insert a formula (Option+=)", ariaLabel: "Insert a formula" });
      fx.innerHTML = '<span aria-hidden="true"><i>f</i>(<i>x</i>)</span>';
      const refresh = () => {
        box.style.height = "auto";
        box.style.height = `${box.scrollHeight + 2}px`;
        preview.hidden = !/\$[^$\n]*\S[^$\n]*\$/.test(box.value);
        if (!preview.hidden) preview.innerHTML = renderMathText(box.value);
      };
      // Only real edits save (never the initial render, which could overwrite saved work).
      const changed = () => {
        answers[p.id] = box.value;
        refresh();
        scheduleSave(exam.id);
      };
      box.addEventListener("input", changed);
      fx.addEventListener("click", () => math.openFor(box, changed, fx));
      math.attach(box, changed, fx);
      requestAnimationFrame(refresh);
      return el("section", { className: "card problem-q" },
        el("div", { className: "q-head" }, el("span", { className: "q-num", textContent: `Problem ${i + 1}` }), el("span", { className: "muted small", textContent: `${p.points} points` })),
        html("div", { className: "rich" }, renderMarkdown(p.statement)),
        el("div", { className: "answer-wrap" }, box, fx),
        preview,
      );
    });

    submit.addEventListener("click", async () => {
      const blank = exam.problems.filter((p) => !answers[p.id]?.trim()).length;
      if (!confirm(blank ? `Submit with ${blank} unanswered problem${blank === 1 ? "" : "s"}?` : "Submit your exam for grading?")) return;
      clearTimeout(saveTimer);
      stopTimer();
      math.close({ focusText: false });
      view.replaceChildren(el("div", { className: "exam-page" }, el("div", { className: "card grading-card" }, el("span", { className: "spinner" }), el("h3", { textContent: "Grading your exam…" }), el("p", { className: "muted", textContent: "Checking your work on each problem for partial credit. About 10 to 30 seconds." }))));
      try {
        const res = await postJSON(`/api/exams/${exam.id}/submit`, { sessionId: deps.getSessionId(), answers });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        upsert(data.exam);
        deps.onUsage(data.usage);
        open(data.exam.id);
      } catch (err) {
        alert(`Grading failed: ${err.message}\nYour answers are saved. Try submitting again.`);
        open(exam.id);
      }
    });

    view.replaceChildren(
      el("div", { className: "exam-bar" }, el("strong", { className: "exam-bar-title", textContent: exam.title }), clock, el("span", { className: "spacer" }), saveExit, submit),
      el("div", { className: "exam-page" },
        el("p", { className: "muted small", textContent: "Answers save automatically. No hints until you submit." }),
        ...cards,
      ),
      mathPanel,
    );
  }

  // ---------- Results ----------
  function renderGraded(exam) {
    const r = exam.attempt.result;
    const pct = Math.round((100 * r.score) / r.max);
    const tookMs = new Date(exam.attempt.submittedAt) - new Date(exam.attempt.startedAt);
    const limit = exam.attempt.timerMinutes;
    const timing = `Finished in ${fmtClock(tookMs)}${limit ? ` (limit ${limit} min${tookMs > limit * 60000 ? ", over time" : ""})` : ""}`;
    const band = (p) => (p >= 80 ? "good" : p >= 50 ? "ok" : "bad");

    const topicBars = r.topics.map((t) => {
      const p = Math.round((100 * t.earned) / t.possible);
      return el("li", { className: `topic-bar ${band(p)}` },
        el("span", { className: "topic-name", textContent: t.topic }),
        el("span", { className: "bar" }, el("i", { style: `width:${p}%` })),
        el("span", { className: "muted small", textContent: `${t.earned}/${t.possible}` }));
    });

    const cards = exam.problems.map((p, i) => {
      const g = r.grades[p.id];
      const mine = exam.attempt.answers[p.id]?.trim();
      const review = el("button", { type: "button", className: g.verdict === "correct" ? "" : "primary", textContent: "Go over this with the tutor" });
      review.addEventListener("click", async () => {
        review.disabled = true;
        const res = await postJSON(`/api/exams/${exam.id}/review/${p.id}`, { sessionId: deps.getSessionId() });
        const data = await res.json();
        if (!res.ok) return alert(data.error);
        close();
        deps.onReview(data.problemId, data.state);
      });
      return el("section", { className: `card problem-q graded ${g.verdict}` },
        el("div", { className: "q-head" },
          el("span", { className: "q-num", textContent: `Problem ${i + 1} · ${p.title}` }),
          el("span", { className: `verdict ${g.verdict}`, textContent: `${VERDICT[g.verdict]} · ${g.points_awarded}/${p.points}` })),
        html("div", { className: "rich statement" }, renderMarkdown(p.statement)),
        el("h4", { textContent: "Your answer" }),
        mine ? html("div", { className: "your-answer" }, renderMathText(mine)) : el("p", { className: "muted", textContent: "No answer given." }),
        el("h4", { textContent: "Feedback" }),
        html("div", { className: "rich" }, renderMarkdown(g.feedback)),
        el("details", { className: "solution" },
          el("summary", { textContent: "Show solution" }),
          html("div", { className: "rich" }, renderMarkdown(p.solution)),
          html("p", { className: "final" }, `<strong>Answer:</strong> ${renderMarkdown(p.final_answer).replace(/^<p>|<\/p>\s*$/g, "")}`)),
        el("div", { className: "actions" }, review),
      );
    });

    const retake = el("button", { type: "button", textContent: "Retake this exam" });
    retake.addEventListener("click", async () => {
      if (!confirm("Clear your answers and score and take this exam again?")) return;
      const res = await postJSON(`/api/exams/${exam.id}/retake`, { sessionId: deps.getSessionId() });
      const updated = await res.json();
      if (!res.ok) return alert(updated.error);
      upsert(updated);
      open(updated.id);
    });
    const newExam = el("button", { type: "button", textContent: "Make another practice exam" });
    newExam.addEventListener("click", openDialog);

    view.replaceChildren(
      el("div", { className: "exam-page" },
        backButton(),
        el("div", { className: "exam-hero result" },
          el("div", { className: `score-ring ${band(pct)}`, style: `--pct:${pct}` }, el("strong", { textContent: `${pct}%` }), el("span", { textContent: `${r.score}/${r.max}` })),
          el("div", {},
            el("p", { className: "eyebrow", textContent: "Practice exam results" }),
            el("h2", { textContent: exam.title }),
            el("p", { className: "muted", textContent: timing }),
          ),
        ),
        el("section", { className: "card" },
          el("h3", { textContent: "By topic" }),
          el("ul", { className: "topic-bars" }, ...topicBars),
          el("p", { className: "fineprint", textContent: "Weakest topics first. Use \"Go over this with the tutor\" on any problem to work through it step by step." }),
        ),
        ...cards,
        el("div", { className: "actions end" }, retake, newExam),
      ),
    );
  }

  async function remove(exam) {
    if (!confirm(`Delete "${exam.title}"?`)) return;
    const res = await fetch(`/api/exams/${exam.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: deps.getSessionId() }) });
    if (!res.ok) return alert((await res.json().catch(() => ({}))).error || "Couldn't delete it.");
    const study = deps.getStudy();
    study.exams = (study.exams ?? []).filter((x) => x.id !== exam.id);
    close();
  }

  window.addEventListener("beforeunload", flushSave);

  return {
    renderList,
    close,
    /** Called when switching sessions: drop any in-memory state from the old one. */
    reset() {
      close();
      building = null;
      renderList();
    },
  };
}
