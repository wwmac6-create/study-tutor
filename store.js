import fs from "node:fs/promises";
import path from "node:path";

/**
 * Disk persistence so study sessions survive server restarts.
 *   data/sessions/<id>.json   session state (conversation, problems, usage, …)
 *   data/files/<id>/<hash>    original uploads (kept so we can cut single PDF pages later)
 * Session ids are validated by the caller (/^[\w-]{8,64}$/), so they're safe as file names.
 */

const DATA_DIR = path.resolve(process.env.DATA_DIR || "data");
const SESSIONS_DIR = path.join(DATA_DIR, "sessions");
const FILES_DIR = path.join(DATA_DIR, "files");

const sessionPath = (id) => path.join(SESSIONS_DIR, `${id}.json`);

// Runtime-only fields that shouldn't be written to disk.
const RUNTIME_KEYS = new Set(["busy", "extracting", "lastUsed", "buildingExam", "grading"]);

export async function loadSession(id) {
  try {
    const s = JSON.parse(await fs.readFile(sessionPath(id), "utf8"));
    s.fileHashes = new Set(s.fileHashes ?? []);
    return s;
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

/** Ids of every saved session. */
export async function listSessionIds() {
  try {
    return (await fs.readdir(SESSIONS_DIR)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

// Serialize writes per session so a slow write can't land after a newer one.
const writeChains = new Map();

export function saveSession(id, session) {
  const json = JSON.stringify(session, (key, value) => {
    if (RUNTIME_KEYS.has(key)) return undefined;
    if (value instanceof Set) return [...value];
    return value;
  });
  const prev = writeChains.get(id) ?? Promise.resolve();
  const next = prev
    .then(async () => {
      await fs.mkdir(SESSIONS_DIR, { recursive: true });
      const tmp = `${sessionPath(id)}.${process.pid}.tmp`;
      await fs.writeFile(tmp, json);
      await fs.rename(tmp, sessionPath(id)); // atomic replace: never a half-written file
    })
    .catch((err) => console.error(`Failed to save session ${id}:`, err.message));
  writeChains.set(id, next);
  return next;
}

export async function saveOriginal(id, hash, buffer) {
  const dir = path.join(FILES_DIR, id);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, hash);
  await fs.writeFile(file, buffer);
  return path.relative(DATA_DIR, file);
}

export const readOriginal = (relPath) => fs.readFile(path.join(DATA_DIR, relPath));

export async function deleteSessionData(id) {
  await writeChains.get(id);
  writeChains.delete(id);
  await fs.rm(sessionPath(id), { force: true });
  await fs.rm(path.join(FILES_DIR, id), { recursive: true, force: true });
}
