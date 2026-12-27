import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { imageSizeOf, type ImageType } from "@/domain/image";
import { checkUpload } from "@/http/image";
import { cleanJpeg, extraParts } from "@/domain/image-content";
import { asItIs } from "@/report/prepare-photo";

const file = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/photos/${name}`));
const LEAK = file("sink-leak.jpg");
const PNG = file("label-worn.png");
const WEBP = file("blurry.webp");
const latin = (text: string) => [...text].map((c) => c.charCodeAt(0));
const insert = (bytes: Uint8Array, at: number, data: number[]) => Uint8Array.from([...bytes.subarray(0, at), ...data, ...bytes.subarray(at)]);
const segment = (marker: number, text: string) => [0xff, marker, 0, text.length + 2, ...latin(text)];
const inJpeg = (marker: number, text: string) => insert(LEAK, 2, segment(marker, text));
const chunk = (name: string, text = "home") => [0, 0, 0, text.length, ...latin(name + text), 0, 0, 0, 0];
const PNG_END = PNG.length - 12;
function withWebpChunk(name: string) {
  const bytes = Uint8Array.from([...WEBP, ...latin(name), 4, 0, 0, 0, ...latin("home")]);
  new DataView(bytes.buffer).setUint32(4, bytes.length - 8, true);
  return bytes;
}

test.each<[string, ImageType]>([
  ["sink-leak.jpg", "image/jpeg"],
  ["display.jpg", "image/jpeg"],
  ["label-worn.png", "image/png"],
  ["blurry.webp", "image/webp"],
])("%s is only a picture", (name, type) => expect(extraParts(file(name), type)).toEqual([]));

describe("everything else has a name", () => {
  test.each<[string, Uint8Array, ImageType, string]>([
    ["camera data with the place", file("phone.jpg"), "image/jpeg", "segment e1"],
    ["press data", inJpeg(0xed, "Photoshop 3.0\0home"), "image/jpeg", "segment ed"],
    ["a comment", inJpeg(0xfe, "home"), "image/jpeg", "segment fe"],
    ["several pictures in one file", inJpeg(0xe2, "MPF\0"), "image/jpeg", "segment e2"],
    ["a small preview in the header", inJpeg(0xe0, "JFIF\0\x01\x01\0\0\x01\0\x01\x01\x01rgb"), "image/jpeg", "segment e0"],
    ["a preview in its own segment", inJpeg(0xe0, "JFXX\0\x10"), "image/jpeg", "segment e0"],
    ["a second picture behind the first", Uint8Array.from([...LEAK, ...LEAK]), "image/jpeg", "data after the end"],
    ["a comment between two scans", insert(LEAK, LEAK.length - 2, segment(0xfe, "home")), "image/jpeg", "segment fe"],
    ["PNG text", insert(PNG, PNG_END, chunk("tEXt")), "image/png", "tEXt"],
    ["PNG camera data", insert(PNG, PNG_END, chunk("eXIf")), "image/png", "eXIf"],
    ["data behind a PNG", Uint8Array.from([...PNG, 1]), "image/png", "data after the end"],
    ["WebP camera data", withWebpChunk("EXIF"), "image/webp", "EXIF"],
    ["something unknown in WebP", withWebpChunk("ABCD"), "image/webp", "ABCD"],
    ["data behind a WebP", Uint8Array.from([...WEBP, 1]), "image/webp", "data after the end"],
  ])("%s", (_name, bytes, type, part) => expect(extraParts(bytes, type)).toEqual([part]));

  test.each<[ImageType, Uint8Array]>([["image/jpeg", LEAK], ["image/png", PNG], ["image/webp", WEBP]])(
    "a %s that was cut off is not clean",
    (type, bytes) => expect(extraParts(bytes.slice(0, bytes.length - 20), type)).toEqual(["damaged"]),
  );
});

test("a JPEG is cleaned without touching the picture", () => {
  const dirty = insert(inJpeg(0xe1, "Exif\0\0home"), LEAK.length, []);
  expect(cleanJpeg(Uint8Array.from([...dirty, 1, 2]))).toEqual(LEAK);
  expect(cleanJpeg(LEAK.slice(0, 500))).toBeNull();
});

describe("a photo is sent as it is only if nothing has to change", () => {
  test("small and clean", () => {
    expect(asItIs(LEAK)).toMatchObject({ type: "image/jpeg", width: 900, height: 675, data: { size: LEAK.length } });
  });

  test.each<[string, Uint8Array<ArrayBuffer>]>([
    ["with camera data", file("phone.jpg")],
    ["larger than the model sees", cleanJpeg(file("phone.jpg"))!],
    ["not an accepted type", Uint8Array.from(latin("....ftypheic"))],
    ["damaged", LEAK.slice(0, 500)],
  ])("%s: no", (_name, bytes) => expect(asItIs(bytes)).toBeNull());

  test("the phone photo is stored sideways, so its rotation mark must not simply be removed", () => {
    expect(imageSizeOf(file("phone.jpg"), "image/jpeg")).toEqual({ width: 2016, height: 1512 });
  });
});

test("an upload has to be exactly what was announced", () => {
  const announced = { type: "image/jpeg" as const, bytes: LEAK.length, width: 900, height: 675 };
  expect(() => checkUpload(LEAK, announced)).not.toThrow();
  for (const change of [{ bytes: LEAK.length + 1 }, { width: 901 }, { height: 676 }]) {
    expect(() => checkUpload(LEAK, { ...announced, ...change })).toThrow("another size");
  }
});
