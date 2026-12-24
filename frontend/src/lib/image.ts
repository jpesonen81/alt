export const MAX_IMAGE_BYTES = 2 * 1_024 * 1_024;
export const MAX_IMAGES_PER_ENTRY = 6;
export const ACCEPTED_IMAGE_TYPES = "image/jpeg,image/png,image/webp,image/gif";

const ACCEPTED = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export function isAcceptedImage(file: File): boolean {
  return ACCEPTED.has(file.type);
}

export async function convertImageToWebp(file: File): Promise<Blob> {
  if (!isAcceptedImage(file)) {
    throw new Error("Choose a JPEG, PNG, WebP, or GIF image.");
  }

  const bitmap = await loadBitmap(file);
  try {
    let width = bitmap.width;
    let height = bitmap.height;
    const maxEdge = 2_048;
    if (Math.max(width, height) > maxEdge) {
      const scale = maxEdge / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }

    for (let attempt = 0; attempt < 8; attempt += 1) {
      for (const quality of [0.86, 0.74, 0.62, 0.5, 0.4]) {
        const blob = await encodeWebp(bitmap, width, height, quality);
        if (blob.size <= MAX_IMAGE_BYTES) return blob;
      }
      width = Math.max(1, Math.round(width * 0.82));
      height = Math.max(1, Math.round(height * 0.82));
    }
  } finally {
    bitmap.close();
  }

  throw new Error("That image could not be reduced under 2 MiB.");
}

async function loadBitmap(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    throw new Error("That image could not be read.");
  }
}

async function encodeWebp(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot convert images.");
  context.drawImage(bitmap, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, "image/webp", quality);
  });
  if (blob?.type === "image/webp") return blob;
  return encodeWebpWithWasm(context.getImageData(0, 0, width, height), quality);
}

async function encodeWebpWithWasm(imageData: ImageData, quality: number): Promise<Blob> {
  try {
    const { default: encode } = await import("@jsquash/webp/encode");
    const buffer = await encode(imageData, { quality: Math.round(quality * 100) });
    return new Blob([buffer], { type: "image/webp" });
  } catch {
    throw new Error("This browser cannot write WebP images.");
  }
}
