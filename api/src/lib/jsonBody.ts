import { AppError } from "./errors";

function bodyTooLarge(maxBytes: number): AppError {
  return new AppError(
    413,
    "payload_too_large",
    `Request body must be at most ${maxBytes} bytes.`,
  );
}

async function readCappedJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const rawContentLength = request.headers.get("content-length");
  const contentLength = rawContentLength === null ? undefined : Number(rawContentLength);
  if (contentLength !== undefined && Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw bodyTooLarge(maxBytes);
  }
  if (!request.body) {
    throw new AppError(400, "bad_request", "Request body must be valid JSON.");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw bodyTooLarge(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function parseCappedJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  try {
    return await readCappedJsonBody(request, maxBytes);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, "bad_request", "Request body must be valid JSON.");
  }
}
