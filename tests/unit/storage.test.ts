import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AwsV4Signer } from "aws4fetch";
import { StorageUnavailableError } from "@/domain/errors";
import { createS3Store } from "@/storage/s3";

// The example from the AWS documentation. The key is split, because it looks like a real one.
const EXAMPLE = {
  accessKeyId: ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
  secretAccessKey: ["wJalrXUtnFEMI/K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/"),
};
const store = createS3Store({ bucket: "examplebucket", region: "us-east-1", credentials: async () => EXAMPLE });
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  request.mockReset();
  vi.unstubAllGlobals();
});

test("the signature is the one from the AWS documentation", async () => {
  const signer = new AwsV4Signer({
    ...EXAMPLE,
    url: "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Expires=86400",
    service: "s3", region: "us-east-1", method: "GET", datetime: "20130524T000000Z", signQuery: true,
  });
  expect((await signer.sign()).url.searchParams.get("X-Amz-Signature")).toBe(
    "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

describe("links", () => {
  test("an upload link fixes the type, the length and that nothing is replaced, for five minutes", async () => {
    const { url, headers } = await store.uploadLink("photos/a.jpg", { type: "image/jpeg", bytes: 123 });
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin + pathname).toBe("https://examplebucket.s3.us-east-1.amazonaws.com/photos/a.jpg");
    expect(searchParams.get("X-Amz-Expires")).toBe("300");
    expect(searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host;if-none-match");
    // The browser adds the length.
    expect(headers).toEqual({ "content-type": "image/jpeg", "if-none-match": "*" });
    const longer = await store.uploadLink("photos/a.jpg", { type: "image/jpeg", bytes: 124 });
    expect(new URL(longer.url).searchParams.get("X-Amz-Signature")).not.toBe(searchParams.get("X-Amz-Signature"));
    expect(request).not.toHaveBeenCalled();
  });

  test("a link to look at a photo is short-lived too", async () => {
    expect(new URL(await store.viewLink("photos/a.jpg")).searchParams.get("X-Amz-Expires")).toBe("300");
  });
});

describe("requests to the bucket", () => {
  test("reads and deletes with a signed request", async () => {
    request.mockResolvedValueOnce(new Response("bytes")).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(new TextDecoder().decode((await store.read("photos/a.jpg", 10))!)).toBe("bytes");
    await store.remove("photos/a.jpg");
    const sent = request.mock.calls.map(([r]) => r as Request);
    expect(sent.map((r) => r.method)).toEqual(["GET", "DELETE"]);
    expect(sent[0].headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
  });

  test("a missing file is null, and a larger one than allowed is not read", async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(new Response("too long"));
    expect(await store.read("photos/a.jpg", 5)).toBeNull();
    await expect(store.read("photos/a.jpg", 5)).rejects.toMatchObject({ code: "body_too_large" });
  });

  test("no answer can pass, a refusal is our own mistake", async () => {
    request.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(store.read("photos/a.jpg", 5)).rejects.toThrow(StorageUnavailableError);
    request.mockImplementation(async () => new Response(null, { status: 503 }));
    await expect(store.read("photos/a.jpg", 5)).rejects.toThrow(StorageUnavailableError);
    request.mockImplementation(async () => new Response(null, { status: 403 }));
    await expect(store.read("photos/a.jpg", 5)).rejects.toThrow("refused GET with status 403");
  });
});
