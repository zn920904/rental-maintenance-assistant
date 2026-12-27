import { imageSizeOf, imageTypeOf, IMAGE_TYPES, type ImageType } from "@/domain/image";
import { readLimited } from "./input";
import { Problem } from "./problem";

// The limits of Claude on Bedrock: 5 MB in base64, which is 3.75 MB of image, and 8000 pixels.
export const MAX_IMAGE_BYTES = 3_750_000;
const MAX_SIDE = 8000;

export type Photo = { bytes: Uint8Array; type: ImageType; width: number; height: number };

// The body is the image itself. Everything here is checked before a model is called.
export async function readPhoto(req: Request): Promise<Photo> {
  const label = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const type = IMAGE_TYPES.find((t) => t === (label === "image/jpg" ? "image/jpeg" : label));
  if (!type) throw new Problem("unsupported_media_type", `send one of ${IMAGE_TYPES.join(", ")}`);

  const bytes = await readLimited(req, MAX_IMAGE_BYTES);
  // The label is only a claim. A renamed file must not reach the model as an image.
  const actual = imageTypeOf(bytes);
  if (actual !== type) {
    throw new Problem("image_type_mismatch", `sent as ${type}, but the content is ${actual ?? "not an accepted image"}`);
  }
  const size = imageSizeOf(bytes, type);
  if (!size) throw new Problem("image_unreadable", "the image is damaged; send another photo");
  if (Math.max(size.width, size.height) > MAX_SIDE) {
    throw new Problem("image_too_large", `at most ${MAX_SIDE} x ${MAX_SIDE} pixels`);
  }
  return { bytes, type, ...size };
}
