import { describe, expect, test, vi } from "vitest";
import { eventStream } from "@/http/sse";
import { addPhoto, reload, RESEND_DELAYS, sendMessage, sendReport, startConversation } from "@/report/effects";
import type { Review } from "@/report/machine";
import type { PreparedPhoto } from "@/report/prepare-photo";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const TURN = { kind: "question", message: "Which room?", quickReplies: [] };
const signal = new AbortController().signal;
const problem = (status: number, code: string, extra = {}) =>
  Response.json({ type: `urn:rental-maintenance:problem:${code}`, status, ...extra }, { status });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

type Reply = Response | (() => Promise<Response>);
function server(...replies: Reply[]) {
  const sent: { url: string; init: RequestInit }[] = [];
  const request = vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    const reply = replies.shift() ?? offline;
    return typeof reply === "function" ? reply() : reply;
  });
  return { request: request as unknown as typeof fetch, sent, bodies: () => sent.map((s) => JSON.parse(String(s.init.body))) };
}
// The server's own code writes the frames, so both sides are tested against each other.
const stream = (...events: [string, unknown][]) =>
  eventStream(new Request("http://test.local"), async (send) => events.forEach(([name, data]) => send(name, data)));
const final = (turn: unknown = TURN) => stream(["final", { messageId: "a1", turn }]);

const PENDING = { clientMessageId: "m1", text: "tap", preview: null };
async function message(...replies: Reply[]) {
  const { request, bodies } = server(...replies);
  const texts: (string | null)[] = [];
  const event = await sendMessage(request, "c1", PENDING, { signal, onText: (t) => texts.push(t), delays: [1, 1] });
  return { event, texts, bodies: bodies() };
}

describe("sending a message", () => {
  test("shows the text while it grows, then the answer", async () => {
    const { event, texts } = await message(
      stream(["partial", { message: "Whi" }], ["reset", {}], ["partial", { message: "厨房?" }], ["final", { messageId: "a1", turn: TURN }]),
    );
    expect(texts).toEqual(["Whi", null, "厨房?"]);
    expect(event).toEqual({ type: "TURN_OK", messageId: "a1", turn: TURN });
  });

  test("frames and characters may be cut anywhere", async () => {
    const bytes = new Uint8Array(await stream(["partial", { message: "厨房" }], ["final", { messageId: "a1", turn: TURN }]).arrayBuffer());
    const body = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const { event, texts } = await message(new Response(body));
    expect(texts).toEqual(["厨房"]);
    expect(event.type).toBe("TURN_OK");
  });

  test("a message that is being answered already is sent again with the same id", async () => {
    const { event, bodies } = await message(problem(409, "turn_running"), problem(409, "turn_running"), final());
    expect(event.type).toBe("TURN_OK");
    expect(bodies).toEqual(Array(3).fill({ clientMessageId: "m1", text: "tap" }));
  });

  test("after the last wait the tenant decides", async () => {
    const { event, bodies } = await message(...Array.from({ length: 9 }, () => problem(409, "turn_running")));
    expect(event).toMatchObject({ type: "TURN_FAILED", problem: { kind: "retryable", message: expect.stringContaining("still working") } });
    expect(bodies).toHaveLength(3);
  });

  test("waits longer than the lease of the server, which is 20 seconds", () => {
    expect(RESEND_DELAYS.reduce((a, b) => a + b)).toBeGreaterThan(20_000);
  });

  test.each<[string, Reply, string]>([
    ["no network", offline, "retryable"],
    ["503", problem(503, "x"), "retryable"],
    ["429", problem(429, "x"), "retryable"],
    ["an HTML error page", new Response("<html>", { status: 502 }), "retryable"],
    ["an answer of another shape", final({ kind: "poem" }), "retryable"],
    ["a stream that ends too early", stream(["partial", { message: "Whi" }]), "retryable"],
    ["a bug on the server", stream(["error", { status: 500, type: "urn:x:internal_error" }]), "retryable"],
    ["superseded before the stream", problem(409, "turn_superseded"), "superseded"],
    ["superseded in the stream", stream(["error", { status: 409, type: "urn:x:turn_superseded" }]), "superseded"],
    ["a closed conversation", problem(409, "conversation_closed"), "fatal"],
    ["an unknown conversation", problem(404, "not_found"), "fatal"],
  ])("%s -> %s", async (_name, reply, kind) => {
    const { event, bodies } = await message(reply);
    expect(event).toMatchObject({ type: "TURN_FAILED", problem: { kind } });
    expect(bodies).toHaveLength(1);
  });

  test("stops waiting when the tenant leaves the conversation", async () => {
    const left = new AbortController();
    const { request, sent } = server(problem(409, "turn_running"), final());
    const event = sendMessage(request, "c1", PENDING, { signal: left.signal, onText: () => {}, delays: [60_000] });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    left.abort();
    await event;
    expect(sent).toHaveLength(1);
  });
});

describe("the other requests", () => {
  test("starting", async () => {
    const { request, bodies } = server(Response.json({ id: "c1", emergency: null }, { status: 201 }));
    expect(await startConversation(request, "u1", SAFE, signal)).toEqual({ type: "STARTED", conversationId: "c1", emergency: null });
    expect(bodies()).toEqual([{ unitId: "u1", safety: SAFE }]);
    expect(await startConversation(server(offline).request, "u1", SAFE, signal)).toMatchObject({ type: "START_FAILED" });
  });

  test("reloading", async () => {
    const answer = { status: "open", messages: [{ id: "1", role: "tenant", text: "tap", turn: null }] };
    expect(await reload(server(Response.json(answer)).request, "c1", signal)).toEqual({ type: "RELOADED", ...answer });
    expect(await reload(server(problem(500, "x")).request, "c1", signal)).toMatchObject({ type: "RELOAD_FAILED" });
  });
});

describe("adding a photo", () => {
  const file = new File(["original"], "leak.jpg", { type: "image/jpeg" });
  const prepared: PreparedPhoto = { type: "image/jpeg", width: 4, height: 3, data: new Blob(["small"]) };
  const upload = { url: "https://bucket.test/photos/x.jpg?signed", method: "PUT", headers: { "content-type": "image/jpeg", "if-none-match": "*" } };
  const place = () => Response.json({ id: "s1", upload }, { status: 201 });
  const stored = () => Response.json({ id: "s1", status: "stored" });
  const READING = { readable: true, draftText: "Water", emergency: null };
  const add = async (replies: Reply[], ready: PreparedPhoto | null = prepared) => {
    const { request, sent } = server(...replies);
    return { event: await addPhoto(request, "c1", { id: "p1", file }, signal, async () => ready), sent };
  };

  test("asks for a place, sends the prepared photo there, has it checked and read", async () => {
    const { event, sent } = await add([place(), new Response(), stored(), Response.json(READING)]);
    expect(event).toEqual({ type: "PHOTO_READ", id: "p1", stored: { id: "s1", name: "leak.jpg" }, reading: READING });
    expect(sent.map((s) => s.url)).toEqual([
      "/api/conversations/c1/photos", upload.url, "/api/conversations/c1/photos/s1/complete", "/api/conversations/c1/photos/s1/reading",
    ]);
    expect(JSON.parse(String(sent[0].init.body))).toEqual({ type: "image/jpeg", width: 4, height: 3, bytes: 5 });
    expect(sent[1].init).toMatchObject({ method: "PUT", headers: upload.headers, body: prepared.data });
  });

  test("a file that the browser cannot open is not sent", async () => {
    const { event, sent } = await add([], null);
    expect(event).toMatchObject({ type: "PHOTO_FAILED", message: expect.stringContaining("JPEG, PNG or WebP") });
    expect(sent).toEqual([]);
  });

  test.each<[string, Reply[], string]>([
    ["too many photos", [problem(409, "photo_limit")], "No more photos"],
    ["no place", [offline], "could not be sent"],
    ["a refused upload", [place(), new Response(null, { status: 403 })], "could not be sent"],
    ["a lost connection", [place(), offline], "could not be sent"],
    ["a refused file", [place(), new Response(), problem(422, "image_has_extra_data")], "could not be sent"],
  ])("%s: nothing is attached", async (_name, replies, words) => {
    const { event, sent } = await add(replies);
    expect(event).toEqual({ type: "PHOTO_FAILED", id: "p1", message: expect.stringContaining(words) });
    expect(sent).toHaveLength(replies.length);
  });

  test("a stored photo stays attached when it cannot be read", async () => {
    const { event } = await add([place(), new Response(), stored(), problem(503, "photo_not_read")]);
    expect(event).toMatchObject({ type: "PHOTO_FAILED", stored: { id: "s1", name: "leak.jpg" }, message: expect.stringContaining("was added") });
  });
});

describe("sending the report", () => {
  const review = {
    conversationId: "c1",
    report: { category: "plumbing", room: null, description: "tap", safety: SAFE },
    photos: [{ id: "s1", name: "leak.jpg" }],
    sameAs: null,
    submit: { clientRequestId: "r1", sending: true },
  } as Review;
  const report = (reply: Reply, change = {}) => {
    const { request, bodies } = server(reply);
    return sendReport(request, "u1", { ...review, ...change }, signal).then((event) => ({ event, body: bodies()[0] }));
  };

  test("carries everything the ticket needs", async () => {
    const result = { safetyInstructions: [], ticket: { id: "t1", severity: "routine", deadlines: [] } };
    const { event, body } = await report(Response.json(result, { status: 201 }), { sameAs: "none" });
    expect(event).toEqual({ type: "REPORTED", result });
    expect(body).toEqual({ ...review.report, unitId: "u1", conversationId: "c1", clientRequestId: "r1", photoIds: ["s1"], sameAs: "none" });
  });

  test("similar tickets become a question", async () => {
    const openTickets = [{ id: "t1", openedAt: "2026-12-20T10:00:00Z" }];
    const { event, body } = await report(problem(409, "possible_duplicate", { openTickets }));
    expect(event).toEqual({ type: "POSSIBLE_DUPLICATE", openTickets });
    expect(body).not.toHaveProperty("sameAs");
  });

  test.each<[string, Reply, object]>([
    ["a closed ticket", problem(409, "ticket_closed"), { ticketClosed: true }],
    ["a missing field", problem(422, "validation_failed"), { message: expect.stringContaining("check the form") }],
    ["no network", offline, { message: expect.stringContaining("not confirmed") }],
  ])("%s", async (_name, reply, expected) => {
    expect((await report(reply)).event).toMatchObject({ type: "REPORT_FAILED", ...expected });
  });
});
