import type { ImageType } from "./image";

// Finds everything in an image file that is not picture or colour, such as the place where a photo was
// taken. It asks "is this one of the few known good parts?", so an unknown way to hide data fails too.

type Part = { name: string; start: number; end: number; allowed: boolean };

const WALKERS: Record<ImageType, (view: DataView, bytes: Uint8Array) => Part[]> = {
  "image/jpeg": jpegParts,
  "image/png": pngParts,
  "image/webp": webpParts,
};

function partsOf(bytes: Uint8Array, type: ImageType): Part[] | null {
  try {
    return WALKERS[type](new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes);
  } catch (err) {
    if (err instanceof RangeError) return null; // cut off
    throw err;
  }
}

// The names of the parts that do not belong there. A damaged file never counts as clean.
export function extraParts(bytes: Uint8Array, type: ImageType): string[] {
  const parts = partsOf(bytes, type);
  return parts ? parts.filter((p) => !p.allowed).map((p) => p.name) : ["damaged"];
}

// A JPEG without the extra parts. Only for upright pictures: the camera's rotation mark is lost too.
export function cleanJpeg(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const parts = partsOf(bytes, "image/jpeg")?.filter((p) => p.allowed);
  if (!parts) return null;
  const clean = new Uint8Array(parts.reduce((sum, p) => sum + p.end - p.start, 0));
  let at = 0;
  for (const { start, end } of parts) {
    clean.set(bytes.subarray(start, end), at);
    at += end - start;
  }
  return clean;
}

const text = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

function jpegParts(view: DataView, bytes: Uint8Array): Part[] {
  const parts: Part[] = [{ name: "start", start: 0, end: 2, allowed: true }];
  let at = 2;
  while (true) {
    const start = at;
    if (view.getUint8(at) !== 0xff) throw new RangeError("not a marker");
    while (view.getUint8(at) === 0xff) at++;
    const marker = view.getUint8(at++);
    if (marker === 0xd9) {
      parts.push({ name: "end", start, end: at, allowed: true });
      // Some phones append a second picture, for example with depth.
      if (at < bytes.length) parts.push({ name: "data after the end", start: at, end: bytes.length, allowed: false });
      return parts;
    }
    const data = at + 2;
    at += view.getUint16(at);
    if (marker === 0xda) at = endOfScan(view, at);
    if (at > bytes.length) throw new RangeError("cut off");
    const name = `segment ${marker.toString(16)}`;
    parts.push({ name, start, end: at, allowed: isPicture(marker, bytes, data) });
  }
}

// The compressed picture runs until the next real marker. A picture can have several of these.
function endOfScan(view: DataView, at: number) {
  while (true) {
    if (view.getUint8(at) === 0xff) {
      const next = view.getUint8(at + 1);
      if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return at;
    }
    at++;
  }
}

function isPicture(marker: number, bytes: Uint8Array, data: number) {
  if (marker >= 0xc0 && marker <= 0xcf) return true; // frames and tables
  if ([0xda, 0xdb, 0xdc, 0xdd].includes(marker)) return true; // scan, tables, line count, restarts
  // A basic header, but without the small preview picture it can carry
  if (marker === 0xe0) return text(bytes, data, 5) === "JFIF\0" && bytes[data + 12] === 0 && bytes[data + 13] === 0;
  if (marker === 0xe2) return text(bytes, data, 12) === "ICC_PROFILE\0";
  if (marker === 0xee) return text(bytes, data, 5) === "Adobe";
  return false;
}

const PNG_PARTS = ["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "pHYs", "sBIT", "bKGD"];

function pngParts(view: DataView, bytes: Uint8Array): Part[] {
  const parts: Part[] = [];
  let at = 8;
  while (true) {
    const start = at;
    const name = text(bytes, at + 4, 4);
    at += view.getUint32(at) + 12;
    if (at > bytes.length) throw new RangeError("cut off");
    parts.push({ name, start, end: at, allowed: PNG_PARTS.includes(name) });
    if (name !== "IEND") continue;
    if (at < bytes.length) parts.push({ name: "data after the end", start: at, end: bytes.length, allowed: false });
    return parts;
  }
}

const WEBP_PARTS = ["VP8 ", "VP8L", "VP8X", "ALPH", "ICCP"];

function webpParts(view: DataView, bytes: Uint8Array): Part[] {
  const parts: Part[] = [];
  const end = view.getUint32(4, true) + 8;
  if (end > bytes.length) throw new RangeError("cut off");
  let at = 12;
  while (at < end) {
    const start = at;
    const size = view.getUint32(at + 4, true);
    at += 8 + size + (size % 2);
    if (at > end) throw new RangeError("cut off");
    const name = text(bytes, start, 4);
    parts.push({ name: name.trim(), start, end: at, allowed: WEBP_PARTS.includes(name) });
  }
  if (end < bytes.length) parts.push({ name: "data after the end", start: end, end: bytes.length, allowed: false });
  return parts;
}
