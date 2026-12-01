# Study Tutor

An AI tutor for STEM homework and exam prep, built on Claude. Drop in your lecture notes, problem sets, or practice exams (PDF, Word, screenshots), and it pulls out every problem and walks you through them one step at a time, Socratic-style: it asks guiding questions instead of handing over answers.

## Features

- **Upload study materials.** PDFs, Word (.docx), screenshots, and photos. Each problem is extracted with its math as LaTeX, along with a cheat sheet of the formulas and conventions in your notes.
- **Guided tutoring.** One step at a time, using your course's notation. Answer keys in your materials are used to check your work but never revealed.
- **Visual explanations.** Equations rendered with KaTeX, a "board" for givens and worked steps, and simple SVG diagrams.
- **Predicted practice exams.** Upload past exams and the app compares them to find the topics and problem styles that keep coming up. It then writes a new exam weighted toward what's most likely next. Every answer key is checked by an independent solve. Take it with an optional timer and get partial-credit grading with a breakdown by topic.
- **Interactive simulations.** The tutor can build small interactive visuals (sliders, animations, graphs) to build intuition. They run in a sandboxed iframe with no network access.
- **Formula input.** A MathLive editor: type `x^2`, `v_0`, `a/b`, `theta` and it formats as you go.
- **Text or voice.** Voice mode reads replies aloud. On-device speech recognition uses Whisper in the browser, so audio never leaves your computer.
- **Progress and sessions.** Problems are marked as you finish them, and sessions are saved to disk. Switch between sessions, rename them, or delete them.
- **Cost-aware.** After the first read, chat turns send a compact cheat sheet plus the current problem (and only that problem's PDF page if it has a figure), not the whole file. Prompt caching covers the rest. The settings panel shows token use and estimated cost.

## Quick start

Requires Node.js 18+ and a Claude API key from the [Claude Console](https://platform.claude.com). API usage is billed separately from Claude Pro and Max subscriptions.

```bash
git clone https://github.com/<you>/study-tutor.git
cd study-tutor
npm install
cp .env.example .env   # then put your API key in .env
npm start
```

Then open http://localhost:3000. Chrome, Edge, or Safari are recommended.

## Configuration

| Setting | Where |
| --- | --- |
| `ANTHROPIC_API_KEY` | `.env` (required) |
| `PORT` | `.env` (default `3000`) |
| `DATA_DIR` | `.env` (default `./data`): where sessions and uploads are stored |
| Model and prices | `config.js` (default `claude-opus-5-5`) |
| Tutor behavior | `prompts.js` (system prompt) |

## How it works

```
Browser (public/)                       Server (Express)                     Claude API
──────────────────                      ────────────────                     ──────────
upload files ─────────────────────────▶ /api/materials ── Files API upload ─▶ extract problems,
                                          saves originals to data/            cheat sheet (JSON)
click a problem / type ───────────────▶ /api/chat ──── streaming request ──▶ tutor reply
  ◀── streamed reply (SSE) ──────────── cheat sheet + problem + figure page
markdown + KaTeX + board rendering      sessions persisted in data/sessions/
```

- `server.js`: API routes, sessions, streaming, token accounting
- `extract.js`: one-time problem and cheat-sheet extraction (structured outputs)
- `exam.js`: practice exams (analyze past exams, write problems, verify independently, grade)
- `files.js`: uploads to the Files API, Word conversion, single-page PDF extraction
- `store.js`: JSON persistence in `data/`
- `public/js/`: UI (`main.js`), rendering (`render.js`), practice exams (`exams.js`), sandboxed simulations (`sims.js`), formula editor, speech in and out

## Privacy

- Your API key stays in `.env` on your machine. It's git-ignored and never sent to the browser.
- Sessions and original uploads are stored locally in `data/`, which is also git-ignored.
- Uploaded files and messages are sent to Anthropic's API to generate replies. Uploaded files remain in your account's Files storage until you delete the session.
- Voice input with the On-device setting runs Whisper in the browser. Audio is not uploaded.

## Limitations

- This is a single-user local app. Every saved session is visible to whoever can open the page, so don't expose it to the internet without adding accounts.
- Equations made with Word's equation editor don't survive `.docx` conversion. Export to PDF instead.
- The tutor can make mistakes, especially on problems without an answer key.
