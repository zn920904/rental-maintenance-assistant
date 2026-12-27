import { imageSizeOf, imageTypeOf, type ImageType, type Size } from "@/domain/image";
import { extraParts } from "@/domain/image-content";
import { Problem } from "./problem";

export type AnnouncedPhoto = Size & { type: ImageType; bytes: number };

// The signed link limits the type and the size of an upload, but not what the bytes are.
export function checkUpload(bytes: Uint8Array, announced: AnnouncedPhoto) {
  // The label is only a claim. A renamed file must not reach the model as an image.
  const actual = imageTypeOf(bytes);
  if (actual !== announced.type) {
    throw new Problem("image_type_mismatch", `announced as ${announced.type}, but the content is ${actual ?? "not an accepted image"}`);
  }
  const size = imageSizeOf(bytes, actual);
  if (!size) throw new Problem("image_unreadable", "the image is damaged; send another photo");
  if (bytes.length !== announced.bytes || size.width !== announced.width || size.height !== announced.height) {
    throw new Problem("upload_mismatch", "the uploaded image has another size than announced");
  }
  const extra = extraParts(bytes, actual);
  if (extra.length > 0) {
    throw new Problem("image_has_extra_data", `remove everything but the picture: ${[...new Set(extra)].join(", ")}`);
  }
}
