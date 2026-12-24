import { MAX_ATTACHMENT_BYTES, WEBP_MEDIA_TYPE } from "./attachmentLimits";
import { AppError } from "./errors";

export function isWebpContentType(value: string | undefined): boolean {
  if (!value) return false;
  return value.split(";")[0]?.trim().toLowerCase() === WEBP_MEDIA_TYPE;
}

export function isWebpBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16) return false;
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return false;
  }
  const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  return chunk === "VP8 " || chunk === "VP8L" || chunk === "VP8X";
}

export function attachmentBodyTooLarge(): AppError {
  return new AppError(
    413,
    "payload_too_large",
    `Image must be at most ${MAX_ATTACHMENT_BYTES} bytes.`,
  );
}

export async function readAttachmentBody(request: Request): Promise<Uint8Array> {
  const rawContentLength = request.headers.get("content-length");
  const contentLength = rawContentLength === null ? undefined : Number(rawContentLength);
  if (contentLength !== undefined && Number.isFinite(contentLength) && contentLength > MAX_ATTACHMENT_BYTES) {
    throw attachmentBodyTooLarge();
  }
  if (!request.body) {
    throw new AppError(400, "bad_request", "Image body is required.");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_ATTACHMENT_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw attachmentBodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    throw new AppError(400, "bad_request", "Image body is required.");
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
