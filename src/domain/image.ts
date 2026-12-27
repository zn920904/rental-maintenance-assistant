// What a file really is and how large, read from its first bytes without decoding the picture.

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const FILE_ENDINGS: Record<ImageType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

// The limits of Claude on Bedrock: 5 MB in base64, which is 3.75 MB of image, and 8000 pixels.
export const MAX_IMAGE_BYTES = 3_750_000;
export const MAX_SIDE = 8000;

export type Size = { width: number; height: number };

const text = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  if (text(bytes, 0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (text(bytes, 0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 4) === "WEBP") return "image/webp";
  return null;
}

const READERS: Record<ImageType, (view: DataView, bytes: Uint8Array) => Size | null> = {
  "image/png": pngSize,
  "image/jpeg": jpegSize,
  "image/webp": webpSize,
};

// null if the header is damaged or cut off. A size is never made up.
export function imageSizeOf(bytes: Uint8Array, type: ImageType): Size | null {
  try {
    const size = READERS[type](new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes);
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch (err) {
    if (err instanceof RangeError) return null; // DataView refuses to read past the end
    throw err;
  }
}

function pngSize(view: DataView, bytes: Uint8Array) {
  // The standard requires this block to be the first one.
  if (text(bytes, 12, 4) !== "IHDR") return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegSize(view: DataView) {
  let at = 2;
  while (view.getUint8(at) === 0xff) {
    while (view.getUint8(at) === 0xff) at++; // any number of fill bytes may come first
    const marker = view.getUint8(at++);
    // The picture data starts, but no size came before it.
    if (marker === 0xda || marker === 0xd9) return null;
    // C0 to CF start a picture, except three that only hold tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: view.getUint16(at + 3), width: view.getUint16(at + 5) };
    }
    // Everything else, such as the camera's own data, says how long it is.
    at += view.getUint16(at);
  }
  return null;
}

function webpSize(view: DataView, bytes: Uint8Array) {
  switch (text(bytes, 12, 4)) {
    case "VP8 ":
      if (text(bytes, 23, 3) !== "\x9d\x01\x2a") return null;
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    case "VP8L": {
      if (view.getUint8(20) !== 0x2f) return null;
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case "VP8X": {
      const uint24 = (at: number) => view.getUint16(at, true) + (view.getUint8(at + 2) << 16);
      return { width: uint24(24) + 1, height: uint24(27) + 1 };
    }
  }
  return null;
}
