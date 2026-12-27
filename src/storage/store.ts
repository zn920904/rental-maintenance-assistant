import "server-only";
import { env } from "@/config/env";
import type { ImageType } from "@/domain/image";
import { createLocalStore } from "./local";
import { createS3Store } from "./s3";

// How long a link works
export const LINK_SECONDS = 300;

export type Upload = { url: string; method: "PUT"; headers: Record<string, string> };

export type PhotoStore = {
  // A link that allows exactly one upload: this key, this type, this many bytes, once.
  uploadLink(key: string, file: { type: ImageType; bytes: number }): Promise<Upload>;
  viewLink(key: string): Promise<string>;
  // null if there is no such file
  read(key: string, limit: number): Promise<Uint8Array | null>;
  remove(key: string): Promise<void>;
};

let cached: PhotoStore | undefined;

export function photoStore(): PhotoStore {
  const { PHOTO_STORE, PHOTO_BUCKET, PHOTO_DIR, AWS_REGION } = env();
  cached ??=
    PHOTO_STORE === "s3" && PHOTO_BUCKET
      ? createS3Store({ bucket: PHOTO_BUCKET, region: AWS_REGION })
      : createLocalStore(PHOTO_DIR);
  return cached;
}
