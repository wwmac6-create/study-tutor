import { MODEL, FALLBACK_OPTIONS } from "./config.js";

/**
 * Reads uploaded study materials once and pulls out:
 * - every workable problem, with where it came from (file + page) and whether it needs a figure,
 * - a compact cheat sheet, so later chat turns don't have to resend the original files.
 */

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subject", "summary", "cheat_sheet", "materials", "problems", "topics"],
  properties: {
    subject: { type: "string" },
    summary: { type: "string" },
    cheat_sheet: { type: "string" },
    materials: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["material", "kind", "minutes", "total_points"],
        properties: {
          material: { type: "integer" },
          kind: { type: "string", enum: ["exam", "homework", "notes", "other"] },
          minutes: { type: "integer" },
          total_points: { type: "integer" },
        },
      },
    },
    problems: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "title", "statement", "topic", "material", "page", "has_figure", "points", "reference_answer"],
        properties: {
          label: { type: "string" },
          title: { type: "string" },
          statement: { type: "string" },
          topic: { type: "string" },
          material: { type: "integer" },
          page: { type: "integer" },
          has_figure: { type: "boolean" },
          points: { type: "integer" },
          reference_answer: { type: "string" },
        },
      },
    },
    topics: { type: "array", items: { type: "string" } },
  },
};

const INSTRUCTIONS = `You are preparing a tutoring session from the study materials above (notes, practice exams, problem sets, screenshots). Each material is introduced by a "[Material N: name]" line.

The tutor will NOT see these files again during the session, only what you return here, so be complete and exact.

Return:
- subject: the course subject, e.g. "Physics: kinematics" or "Calculus II".
- summary: one sentence describing what the materials are.
- cheat_sheet: a compact reference of what the materials teach, in Markdown with LaTeX math, at most about 300 words. Include key formulas, definitions, notation and sign conventions, units, and any methods or tips the materials emphasize. Do not include solutions to the problems. If the materials are only problems, list the formulas and concepts they rely on.
- materials: one entry per material.
  - kind: "exam" for exams, midterms, finals, and quizzes (including practice or past exams), "homework" for problem sets and assignments, "notes" for lecture notes, slides, and textbook pages, otherwise "other".
  - minutes: the time limit if the material states one, otherwise 0.
  - total_points: the total points if stated or if every problem has points, otherwise 0.
- problems: every problem or question a student could work through, in the order they appear.
  - label: the number as printed ("3", "4b", "Q2"). If unnumbered, number them in order.
  - title: a short name for what it asks, 3 to 7 words.
  - statement: the complete problem text in Markdown, with math in LaTeX ($...$ inline, $$...$$ display). Include every given value, unit, and sub-part (a), (b), and so on. Keep sub-parts together under their parent problem. If it depends on a figure, also describe the figure in square brackets in as much useful detail as you can (labels, angles, directions, values).
  - topic: the main concept, 1 to 4 words.
  - material: the N of the material it came from.
  - page: the 1-based page number within that material if it is a PDF, otherwise 0.
  - has_figure: true only if solving it requires seeing a diagram, graph, or picture.
  - points: the points it's worth if printed (sum the sub-parts), otherwise 0.
  - reference_answer: if the materials include an answer key or worked solution for this problem, the final answer(s) with units, briefly. Otherwise an empty string. Never put this anywhere else.
  - Worked examples in lecture notes count as problems only if they could be attempted on their own.
- topics: the key concepts the materials cover, 3 to 10 short items.
- If the same problem appears in more than one material (for example the same exam as both PDF and Word), list it once.`;

/**
 * @param {Array<{ record: {name: string}, blocks: object[] }>} items
 * @returns {Promise<{ result: object, usage: object }>}
 */
export async function extractProblems(client, items) {
  const content = items.flatMap((item, i) => [{ type: "text", text: `[Material ${i + 1}: ${item.record.name}]` }, ...item.blocks]);

  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 32000,
    messages: [{ role: "user", content: [...content, { type: "text", text: INSTRUCTIONS }] }],
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    ...FALLBACK_OPTIONS,
  });
  const final = await stream.finalMessage();

  if (final.stop_reason === "refusal") throw new Error("Couldn't read these materials. Try different files.");
  if (final.stop_reason === "max_tokens") throw new Error("These materials are too long to process at once. Try uploading fewer pages.");

  const text = final.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { result: JSON.parse(text), usage: final.usage };
}
