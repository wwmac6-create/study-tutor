import crypto from "node:crypto";
import { toFile } from "@anthropic-ai/sdk";
import mammoth from "mammoth";
import { PDFDocument } from "pdf-lib";

/**
 * Converts browser uploads into Claude content blocks.
 * Images and PDFs are uploaded once to the Files API and referenced by file_id.
 * Word docs are converted to text (plus their embedded images); plain text is sent inline.
 */

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DOC_BYTES = 30 * 1024 * 1024;
const MAX_TEXT_CHARS = 300_000;

export class UploadError extends Error {}

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const hashUpload = (file) => crypto.createHash("sha256").update(String(file?.data ?? "")).digest("hex");

function detectKind({ name = "", mediaType = "" }) {
  const lower = name.toLowerCase();
  if (IMAGE_TYPES.has(mediaType)) return "image";
  if (mediaType === "application/pdf" || lower.endsWith(".pdf")) return "pdf";
  if (mediaType === DOCX_TYPE || lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".doc")) {
    throw new UploadError(`${name}: old .doc files aren't supported. Save it as .docx or PDF and try again.`);
  }
  if (mediaType.startsWith("text/") || /\.(txt|md|csv|json|py|js|tex|m)$/.test(lower)) return "text";
  throw new UploadError(`${name}: unsupported file type. Use images, PDFs, Word (.docx), or text files.`);
}

async function uploadToFilesApi(client, buffer, name, mediaType) {
  const meta = await client.files.upload({ file: await toFile(buffer, name, { type: mediaType }) });
  return meta.id;
}

/** Convert a .docx to plain text and collect embedded images. */
async function convertDocx(buffer) {
  const images = [];
  const { value: html } = await mammoth.convertToHtml(
    { buffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const n = images.length + 1;
        if (IMAGE_TYPES.has(image.contentType)) {
          const data = await image.read();
          if (data.length <= MAX_IMAGE_BYTES) images.push({ n, data, mediaType: image.contentType });
        }
        return { src: `figure-${n}` };
      }),
    },
  );
  const text = html
    .replace(/<img[^>]*src="figure-(\d+)"[^>]*>/g, "\n[Figure $1]\n")
    .replace(/<li>/g, "\n- ")
    .replace(/<\/(p|h\d|li|tr|table|ul|ol)>/g, "\n")
    .replace(/<(td|th)>/g, " | ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, images };
}

/**
 * @param {import("@anthropic-ai/sdk").default} client
 * @param {Array<{name: string, mediaType: string, data: string}>} files  data is base64 (text files: raw string)
 * @param {{ keepOriginal?: (hash: string, buffer: Buffer) => Promise<string> }} [opts]  saves PDFs so pages can be cut later
 * @returns {Promise<Array<{ record: object, blocks: object[] }>>}
 *   record = { name, kind, hash, fileIds, fileId?, imageFileIds?, path? }
 */
export async function filesToBlocks(client, files, { keepOriginal } = {}) {
  const items = [];

  for (const file of files) {
    const name = String(file?.name || "attachment").slice(0, 200);
    if (typeof file?.data !== "string" || !file.data) throw new UploadError(`${name} is empty`);
    const kind = detectKind({ name, mediaType: file.mediaType || "" });
    const record = { name, kind, hash: hashUpload(file), fileIds: [] };
    const blocks = [];

    if (kind === "text") {
      if (file.data.length > MAX_TEXT_CHARS) throw new UploadError(`${name} is too long`);
      blocks.push({ type: "document", title: name, source: { type: "text", media_type: "text/plain", data: file.data } });
    } else {
      const buffer = Buffer.from(file.data, "base64");
      const limit = kind === "image" ? MAX_IMAGE_BYTES : MAX_DOC_BYTES;
      if (buffer.length > limit) throw new UploadError(`${name} is larger than ${limit / 1024 / 1024} MB`);

      if (kind === "image") {
        record.fileId = await uploadToFilesApi(client, buffer, name, file.mediaType);
        record.fileIds.push(record.fileId);
        blocks.push({ type: "image", source: { type: "file", file_id: record.fileId } });
      } else if (kind === "pdf") {
        record.fileId = await uploadToFilesApi(client, buffer, name, "application/pdf");
        record.fileIds.push(record.fileId);
        if (keepOriginal) record.path = await keepOriginal(record.hash, buffer);
        blocks.push({ type: "document", title: name, source: { type: "file", file_id: record.fileId } });
      } else if (kind === "docx") {
        let converted;
        try {
          converted = await convertDocx(buffer);
        } catch {
          throw new UploadError(`${name}: couldn't read this Word file. Try exporting it as PDF.`);
        }
        if (!converted.text && !converted.images.length) throw new UploadError(`${name} looks empty`);
        record.text = converted.text;
        record.imageFileIds = [];
        blocks.push({ type: "document", title: name, source: { type: "text", media_type: "text/plain", data: converted.text || "(no text)" } });
        for (const img of converted.images) {
          const id = await uploadToFilesApi(client, img.data, `${name}-figure-${img.n}`, img.mediaType);
          record.fileIds.push(id);
          record.imageFileIds.push(id);
          blocks.push({ type: "text", text: `[Figure ${img.n} from ${name}]` }, { type: "image", source: { type: "file", file_id: id } });
        }
      }
    }
    items.push({ record, blocks });
  }
  return items;
}

/** Cut one page (1-based) out of a PDF and upload it as its own small PDF. Returns the file_id. */
export async function uploadPdfPage(client, pdfBuffer, pageNumber, name) {
  const src = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  if (pageNumber < 1 || pageNumber > src.getPageCount()) throw new Error(`page ${pageNumber} out of range`);
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [pageNumber - 1]);
  out.addPage(page);
  const bytes = Buffer.from(await out.save());
  return uploadToFilesApi(client, bytes, `${name.replace(/\.pdf$/i, "")}-page-${pageNumber}.pdf`, "application/pdf");
}

/** Best-effort cleanup of uploaded files. */
export async function deleteFiles(client, fileIds) {
  await Promise.allSettled(fileIds.map((id) => client.files.delete(id)));
}
