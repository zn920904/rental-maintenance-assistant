import { afterEach, describe, expect, test, vi } from "vitest";
import { runIntake } from "@/ai/intake";
import type { FindTickets, RelatedTicket } from "@/ai/tools";
import * as config from "@/config/env";
import { fakeBedrock, streamAnswer, textThenToolFrames, toolAnswer, turnAnswer, turnFrames } from "./fake-bedrock";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const NOW = new Date("2026-01-15T18:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
const OPEN: RelatedTicket = { id: "id-open", status: "open", rooms: ["kitchen"], openedAt: daysAgo(3), closedAt: null };
const REPAIRED: RelatedTicket = { id: "id-done", status: "resolved", rooms: [], openedAt: daysAgo(30), closedAt: daysAgo(20) };
const settings = config.env();

const question = (message: string) => ({ kind: "question", message, quickReplies: [] });
const draft = (relatedTicket: string | null) => ({
  kind: "draft",
  category: "plumbing",
  room: null,
  problem: "The tap drips",
  relatedTicket,
});
const lookup = () => toolAnswer("findTickets", { category: "plumbing" });

async function run(answer: (call: number) => Response, tickets: RelatedTicket[] | null = [OPEN, REPAIRED], stream = false) {
  const { chat, sent } = fakeBedrock(answer);
  const findTickets = vi.fn<FindTickets>(async () => tickets);
  const failures: unknown[] = [];
  const events: string[] = [];
  const result = await runIntake(
    {
      messages: [{ role: "tenant", text: "tap drips, call 555-0100" }],
      safety: SAFE,
      home: { jurisdiction: "US-CA", timeZone: "America/Los_Angeles" },
    },
    async () => chat,
    {
      findTickets,
      onAiFailure: (f) => failures.push(f.toLog()),
      ...(stream && { onText: (text: string) => events.push(text), onReset: () => events.push("RESET") }),
      now: NOW,
    },
  );
  // What the model received as the result of its tool call
  const toolResult = (call: number) =>
    JSON.stringify(sent[call - 1].messages.at(-1)?.content.map((c) => c.toolResult?.content));
  return { result, sent, findTickets, failures, events, toolResult };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a lookup, then the answer", () => {
  test("the draft names the ticket that was found", async () => {
    const { result, sent, findTickets, toolResult } = await run((n) => (n === 1 ? lookup() : turnAnswer(draft("T1"))));
    expect(findTickets.mock.calls).toEqual([["plumbing"]]);
    expect(sent).toHaveLength(2);
    expect(toolResult(2)).toContain("openedDaysAgo");
    expect(result).toMatchObject({
      turn: { kind: "draft", relatedTicket: OPEN },
      toolsUsed: ["findTickets"],
      steps: 2,
      // Both calls are paid for.
      usage: { inputTokens: 1400, outputTokens: 120 },
    });
  });

  test.each([
    ["T1", /already reported/],
    ["T2", /repaired a short time ago/],
    [null, /^Nothing is sent yet/],
  ])("our sentence fits the ticket %s", async (ref, message) => {
    const { result } = await run((n) => (n === 1 ? lookup() : turnAnswer(draft(ref))));
    expect(result.turn).toMatchObject({ message: expect.stringMatching(message) });
  });

  test("the model sees short names and days, but no ids", async () => {
    const { toolResult } = await run((n) => (n === 1 ? lookup() : turnAnswer(draft(null))));
    const seen = JSON.parse(JSON.parse(toolResult(2))[0][0].text);
    expect(seen).toEqual({
      available: true,
      tickets: [
        { ref: "T1", status: "open", rooms: ["kitchen"], openedDaysAgo: 3, resolvedDaysAgo: null },
        { ref: "T2", status: "resolved", rooms: [], openedDaysAgo: 30, resolvedDaysAgo: 20 },
      ],
    });
  });

  test.each(["T9", "id-open", "constructor"])("an invented ticket is dropped: %s", async (ref) => {
    const { result } = await run((n) => (n === 1 ? lookup() : turnAnswer(draft(ref))));
    expect(result.turn).toMatchObject({ kind: "draft", relatedTicket: null });
  });

  test("a ticket named without a lookup is dropped", async () => {
    const { result } = await run(() => turnAnswer(draft("T1")));
    expect(result).toMatchObject({ turn: { relatedTicket: null }, toolsUsed: [], steps: 1 });
  });

  test("a failed search does not stop the report", async () => {
    const { result, toolResult, failures } = await run((n) => (n === 1 ? lookup() : turnAnswer(draft(null))), null);
    expect(toolResult(2)).toContain("available");
    expect(result.turn.kind).toBe("draft");
    expect(failures).toEqual([]);
  });
});

describe("a model that uses tools badly", () => {
  test.each([
    ["a tool that does not exist", "call_Jane_555", {}],
    ["an unknown trade", "findTickets", { category: "garden" }],
    ["an attempt to name another home", "findTickets", { unitId: "other" }],
  ])("%s: the error goes back to the model, and nothing runs", async (_name, tool, input) => {
    const { result, findTickets, toolResult } = await run((n) => (n === 1 ? toolAnswer(tool, input) : turnAnswer(draft(null))));
    expect(findTickets).not.toHaveBeenCalled();
    expect(toolResult(2)).toMatch(/unavailable tool|Invalid input/);
    expect(result).toMatchObject({ turn: { kind: "draft" }, steps: 2, toolsUsed: [] });
  });

  test("a home that the model adds to a valid call is ignored", async () => {
    const { findTickets } = await run((n) =>
      n === 1 ? toolAnswer("findTickets", { category: "plumbing", unitId: "other" }) : turnAnswer(draft(null)),
    );
    expect(findTickets.mock.calls).toEqual([["plumbing"]]);
  });

  test("endless lookups stop after three paid calls, and the tenant gets the form", async () => {
    const { result, sent, failures } = await run(lookup);
    expect(sent).toHaveLength(3);
    expect(result).toMatchObject({ turn: { kind: "form" }, decidedBy: "fallback" });
    expect(failures).toMatchObject([{ reason: "invalid_output" }]);
  });
});

test("streaming: text written before a lookup is taken back", async () => {
  vi.spyOn(config, "env").mockReturnValue({ ...settings, AI_OUTPUT_MODE: "outputFormat" });
  const { result, events } = await run(
    (n) =>
      streamAnswer(
        n === 1
          ? textThenToolFrames(question("I will have a look"), "findTickets", { category: "plumbing" })
          : turnFrames(question("Which room?"), "outputFormat"),
      ),
    [OPEN],
    true,
  );
  const reset = events.indexOf("RESET");
  expect(reset).toBeGreaterThan(0);
  expect(events[reset - 1]).toMatch(/^I will/);
  expect(events.filter((e) => e === "RESET")).toHaveLength(1);
  expect(events.at(-1)).toBe("Which room?");
  expect(result).toMatchObject({
    turn: { kind: "question" },
    steps: 2,
    toolsUsed: ["findTickets"],
    usage: { inputTokens: 1400, outputTokens: 120 },
  });
});

test("streaming: a lookup without any text needs no reset", async () => {
  const { events } = await run(
    (n) => streamAnswer(n === 1 ? textThenToolFrames({}, "findTickets", { category: "plumbing" }) : turnFrames(question("Which room?"), "jsonTool")),
    [],
    true,
  );
  expect(events).toEqual(["Which room?"]);
});
