/** Reads browser files into { name, mediaType, data, kind, previewUrl? } ready to send to the server. */

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const TEXT_EXT = /\.(txt|md|csv|json|py|js|tex|m)$/i;
const MAX_IMAGE_EDGE = 2576; // larger images are downscaled by the API anyway
const MAX_IMAGE_BYTES = 4.5 * 1024 * 1024;
const MAX_DOC_BYTES = 30 * 1024 * 1024;

export const ACCEPT = [
  ...IMAGE_TYPES, "image/heic", "application/pdf", DOCX_TYPE, ".docx", ".txt", ".md", ".csv", ".json", ".tex", ".py", ".js", ".m",
].join(",");

export const fileIcon = (kind) => ({ image: "IMG", pdf: "PDF", docx: "DOC", text: "TXT" })[kind] ?? "FILE";

const blobToBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.split(",")[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

// Downscale / re-encode so every image fits the API's limits.
async function prepareImage(file, name) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`Couldn't read ${name}. Try a PNG or JPEG.`);
  }
  const { width, height } = bitmap;
  if (IMAGE_TYPES.includes(file.type) && Math.max(width, height) <= MAX_IMAGE_EDGE && file.size <= MAX_IMAGE_BYTES) {
    bitmap.close();
    return { blob: file, mediaType: file.type };
  }
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const toBlob = (type, q) => new Promise((res) => canvas.toBlob(res, type, q));
  // Keep PNG for screenshots (crisp text) when it fits; otherwise JPEG.
  let blob = file.type === "image/png" ? await toBlob("image/png") : null;
  if (!blob || blob.size > MAX_IMAGE_BYTES) blob = await toBlob("image/jpeg", 0.88);
  if (blob.size > MAX_IMAGE_BYTES) throw new Error(`${name} is too large even after resizing.`);
  return { blob, mediaType: blob.type };
}

export async function prepareFile(file) {
  const name = file.name || "screenshot.png";
  const lower = name.toLowerCase();

  if (file.type.startsWith("image/")) {
    const { blob, mediaType } = await prepareImage(file, name);
    return { kind: "image", name, mediaType, data: await blobToBase64(blob), previewUrl: URL.createObjectURL(blob) };
  }
  if (file.type === "application/pdf" || lower.endsWith(".pdf") || file.type === DOCX_TYPE || lower.endsWith(".docx")) {
    if (file.size > MAX_DOC_BYTES) throw new Error(`${name} is larger than 30 MB.`);
    const kind = lower.endsWith(".docx") || file.type === DOCX_TYPE ? "docx" : "pdf";
    const mediaType = kind === "docx" ? DOCX_TYPE : "application/pdf";
    return { kind, name, mediaType, data: await blobToBase64(file) };
  }
  if (lower.endsWith(".doc")) throw new Error(`${name}: old .doc files aren't supported. Save as .docx or PDF.`);
  if (file.type.startsWith("text/") || TEXT_EXT.test(name)) {
    return { kind: "text", name, mediaType: "text/plain", data: await file.text() };
  }
  if (lower.endsWith(".pages") || lower.endsWith(".key") || lower.endsWith(".pptx")) {
    throw new Error(`${name}: export it as PDF first.`);
  }
  throw new Error(`${name}: use images, PDFs, Word (.docx), or text files.`);
}

/** Prepare several files; returns the ones that worked plus error messages for the rest. */
export async function prepareFiles(fileList, max) {
  const files = [], errors = [];
  for (const f of [...fileList].slice(0, max)) {
    try {
      files.push(await prepareFile(f));
    } catch (err) {
      errors.push(err.message);
    }
  }
  if (fileList.length > max) errors.push(`Only the first ${max} files were added.`);
  return { files, errors };
}

/** Strip client-only fields before sending. */
export const forUpload = (files) => files.map(({ name, mediaType, data }) => ({ name, mediaType, data }));
