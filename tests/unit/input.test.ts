import { describe, expect, test } from "vitest";
import * as z from "zod";
import { MAX_BODY_BYTES, readBody, ReportBody } from "@/http/input";

const VALID = {
  unitId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  clientRequestId: "6f1d2a0e-7a53-4a0f-9d3e-2f6d0c1b7a11",
  category: "plumbing",
  description: "The tap drips",
  safety: { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false },
};

describe("ReportBody", () => {
  test("drops fields the client must not set", () => {
    const parsed = ReportBody.parse({ ...VALID, severity: "routine", ticketId: "x" });
    expect(parsed).toEqual(VALID);
  });

  test.each([
    ["an unanswered safety question", { safety: { ...VALID.safety, gas_smell: undefined } }, "safety.gas_smell"],
    ["an unknown category", { category: "garden" }, "category"],
    ["an empty description", { description: "  " }, "description"],
    ["a character Postgres cannot store", { description: "a\0b" }, "description"],
    ["a sameAs that is neither an id nor none", { sameAs: "yes" }, "sameAs"],
  ])("rejects %s", (_name, change, field) => {
    const result = ReportBody.safeParse({ ...VALID, ...change });
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual([field]);
  });
});

describe("readBody", () => {
  const post = (body: BodyInit, type = "application/json") =>
    new Request("http://test.local", {
      method: "POST",
      body,
      headers: { "content-type": type },
      duplex: "half", // required by Node for a stream
    } as RequestInit);
  const read = (req: Request) => readBody(req, z.object({ a: z.string() }));

  test.each([
    ["another media type", '{"a":"b"}', "text/plain", "unsupported_media_type"],
    ["a similar media type", '{"a":"b"}', "application/jsonx", "unsupported_media_type"],
    ["broken JSON", '{"a":', "application/json", "malformed_body"],
    ["invalid UTF-8", new Uint8Array([0x22, 0xff, 0x22]), "application/json", "malformed_body"],
    ["invalid fields", '{"a":1}', "application/json", "validation_failed"],
  ])("rejects %s", async (_name, body, type, code) => {
    await expect(read(post(body, type))).rejects.toMatchObject({ code });
  });

  test("stops reading an upload that passes the limit", async () => {
    let pulled = 0;
    // Finite on purpose: a bug must fail this test, not hang it.
    const upload = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++pulled > 100) return controller.close();
        controller.enqueue(new Uint8Array(MAX_BODY_BYTES / 4));
      },
    });
    await expect(read(post(upload))).rejects.toMatchObject({ code: "body_too_large" });
    expect(pulled).toBeLessThan(10);
  });
});
