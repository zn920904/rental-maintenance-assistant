import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { imageTokens } from "@/ai/image-tokens";
import { imageSizeOf, imageTypeOf } from "@/domain/image";
import { MAX_IMAGE_BYTES, readPhoto } from "@/http/image";

const file = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/photos/${name}`));
const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const join = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

function png(width: number, height: number, firstBlock = "IHDR") {
  const sizes = new DataView(new ArrayBuffer(8));
  sizes.setUint32(0, width);
  sizes.setUint32(4, height);
  return join(latin("\x89PNG\r\n\x1a\n\0\0\0\r"), latin(firstBlock), new Uint8Array(sizes.buffer), [8, 2, 0, 0, 0]);
}
const START = [0xff, 0xd8];
const CAMERA_DATA = [0xff, 0xe1, 0, 6, 0xff, 0xc0, 1, 1]; // holds bytes that look like a size
const TABLE = [0xff, 0xc4, 0, 4, 9, 9];
const picture = (marker: number) => [0xff, marker, 0, 17, 8, 0x02, 0x58, 0x03, 0x20, 3]; // 800 x 600
const webp = (chunk: string, data: number[]) => join(latin("RIFF\0\0\0\0WEBP"), latin(chunk), [0, 0, 0, 0], data);

describe("the type comes from the content", () => {
  test.each([
    ["sink-leak.jpg", "image/jpeg", 900, 675],
    ["label-worn.png", "image/png", 960, 600],
    ["blurry.webp", "image/webp", 640, 480],
  ] as const)("%s", (name, type, width, height) => {
    expect(imageTypeOf(file(name))).toBe(type);
    expect(imageSizeOf(file(name), type)).toEqual({ width, height });
  });

  test.each(["%PDF-1.7", "<svg xmlns='http://www.w3.org/2000/svg'/>", "GIF89a", "RIFF\0\0\0\0WAVE", ""])(
    "not an accepted image: %j",
    (start) => expect(imageTypeOf(latin(start))).toBeNull(),
  );
});

describe("the size comes from the header", () => {
  test.each([
    ["camera data and a table before the size", [...CAMERA_DATA, ...TABLE, ...picture(0xc0)]],
    ["a progressive picture", picture(0xc2)],
    ["fill bytes", [0xff, 0xff, 0xff, ...picture(0xc0)]],
  ])("JPEG with %s", (_name, rest) => {
    expect(imageSizeOf(join(START, rest), "image/jpeg")).toEqual({ width: 800, height: 600 });
  });

  test.each([
    ["VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x20, 0x43, 0x58, 0x02], 800, 600],
    ["VP8L", [0x2f, 0x1f, 0xc3, 0x95, 0x00], 800, 600],
    ["VP8X", [0, 0, 0, 0, 0x1f, 0x03, 0, 0x57, 0x02, 0], 800, 600],
  ])("WebP %s", (chunk, data, width, height) => {
    expect(imageSizeOf(webp(chunk, data), "image/webp")).toEqual({ width, height });
  });

  test.each([
    ["PNG without its first block", png(800, 600, "IDAT"), "image/png"],
    ["PNG cut off after 20 bytes", png(800, 600).slice(0, 20), "image/png"],
    ["PNG without a width", png(0, 600), "image/png"],
    ["JPEG that starts the picture without a size", join(START, [0xff, 0xda, 0, 2, 1, 2, 3, 4, 5, 6]), "image/jpeg"],
    ["JPEG cut off", join(START, picture(0xc0).slice(0, 6)), "image/jpeg"],
    ["WebP with a wrong start code", webp("VP8 ", [0, 0, 0, 1, 2, 3, 0x20, 3, 0x58, 2]), "image/webp"],
    ["WebP cut off", webp("VP8X", [0, 0, 0, 0, 1]), "image/webp"],
    ["WebP of an unknown kind", webp("ABCD", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), "image/webp"],
  ] as const)("%s has no size", (_name, bytes, type) => {
    expect(imageSizeOf(bytes, type)).toBeNull();
  });
});

describe("what is refused before a model is called", () => {
  const send = (body: BodyInit, type: string, headers = {}) =>
    readPhoto(
      new Request("http://test.local", {
        method: "POST",
        body,
        headers: { "content-type": type, ...headers },
        duplex: "half",
      } as RequestInit),
    );

  test("image/jpg is JPEG, as some phones write it", async () => {
    expect(await send(file("sink-leak.jpg"), "image/jpg")).toMatchObject({ type: "image/jpeg", width: 900 });
  });

  test.each([
    ["a JPEG sent as PNG", file("sink-leak.jpg"), "image/png", "image_type_mismatch"],
    ["a renamed text file", latin("hello"), "image/jpeg", "image_type_mismatch"],
    ["an empty body", new Uint8Array(), "image/png", "image_type_mismatch"],
    ["a type that is not accepted", latin("<svg/>"), "image/svg+xml", "unsupported_media_type"],
    ["a damaged header", png(800, 600).slice(0, 20), "image/png", "image_unreadable"],
    ["8001 pixels", png(10, 8001), "image/png", "image_too_large"],
    ["too many bytes", new Uint8Array(MAX_IMAGE_BYTES + 1), "image/png", "body_too_large"],
  ])("%s", async (_name, bytes, type, code) => {
    await expect(send(bytes, type)).rejects.toMatchObject({ code });
  });

  test("8000 pixels are accepted", async () => {
    expect(await send(png(8000, 8000), "image/png")).toMatchObject({ width: 8000, height: 8000 });
  });
});

describe("what an image costs", () => {
  // From the published examples for Claude Haiku 4.5
  test.each([
    [4032, 3024, 1270, 952, 1564],
    [3024, 4032, 952, 1270, 1564],
    [1920, 1080, 1456, 819, 1560],
    [960, 600, 960, 600, 770],
  ])("%i x %i is seen as %i x %i, %i tokens", (width, height, seenWidth, seenHeight, tokens) => {
    expect(imageTokens({ width, height })).toEqual({ width: seenWidth, height: seenHeight, tokens });
  });

  test("the largest sizes a phone should send are not made smaller", () => {
    for (const [width, height] of [[1270, 952], [952, 1270], [1456, 819]]) {
      expect(imageTokens({ width, height })).toMatchObject({ width, height });
    }
  });

  test("a very thin image keeps at least one pixel", () => {
    expect(imageTokens({ width: 8000, height: 1 })).toEqual({ width: 1568, height: 1, tokens: 56 });
  });
});
