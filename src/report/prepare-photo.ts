import { imageTokens } from "@/ai/image-tokens";
import { imageSizeOf, imageTypeOf, MAX_IMAGE_BYTES, type ImageType, type Size } from "@/domain/image";
import { cleanJpeg, extraParts } from "@/domain/image-content";

// Makes a photo from a phone ready to send: upright, no larger than what the model sees, and without
// the place, the time and the device that a camera writes into the file.

export type PreparedPhoto = Size & { type: ImageType; data: Blob };

// null if this browser cannot open the file, for example HEIC in Chrome.
export async function preparePhoto(file: Blob): Promise<PreparedPhoto | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return asItIs(bytes) ?? (await redraw(file).catch(() => null));
}

// Drawing a photo again always loses a little quality, so a clean and small one stays as it is.
export function asItIs(bytes: Uint8Array<ArrayBuffer>): PreparedPhoto | null {
  const type = imageTypeOf(bytes);
  const size = type && imageSizeOf(bytes, type);
  if (!size || bytes.length > MAX_IMAGE_BYTES) return null;
  if (imageTokens(size).width !== size.width || extraParts(bytes, type).length > 0) return null;
  return { type, ...size, data: new Blob([bytes], { type }) };
}

async function redraw(file: Blob): Promise<PreparedPhoto | null> {
  const url = URL.createObjectURL(file);
  try {
    // An image element turns the photo upright, and its natural size is the upright one.
    const image = new Image();
    image.src = url;
    await image.decode();
    const { width, height } = imageTokens({ width: image.naturalWidth, height: image.naturalHeight });
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const pen = canvas.getContext("2d");
    if (!pen) return null;
    pen.fillStyle = "white"; // behind transparent parts, which JPEG does not have
    pen.fillRect(0, 0, width, height);
    pen.imageSmoothingQuality = "high";
    pen.drawImage(image, 0, 0, width, height);
    const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    // A browser may add a block of its own, which the server would refuse.
    const clean = drawn && cleanJpeg(new Uint8Array(await drawn.arrayBuffer()));
    return clean && { type: "image/jpeg", width, height, data: new Blob([clean], { type: "image/jpeg" }) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
