import { afterEach, describe, expect, test, vi } from "vitest";
import { runIntake } from "@/ai/intake";
import { writeBrief } from "@/ai/brief";
import * as config from "@/config/env";
import { briefAnswer, fakeBedrock, toolAnswer, turnAnswer } from "./fake-bedrock";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const settings = config.env();
const draft = (room: string | null) => ({
  kind: "draft",
  message: "OK?",
  category: "plumbing",
  room,
  problem: "The tap drips",
  relatedTicket: null,
});

const run = (text: string, { chat }: Pick<ReturnType<typeof fakeBedrock>, "chat">) =>
  runIntake(
    {
      messages: [{ role: "tenant", text }],
      safety: SAFE,
      home: { jurisdiction: "US-CA", timeZone: "America/Los_Angeles" },
    },
    async () => chat,
    { findTickets: async () => [], onAiFailure: () => {} },
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the room of a report", () => {
  test.each([
    ["The kitchen tap drips", "Kitchen sink", "kitchen", "snapped"],
    ["The bathroom tap drips", "kitchen", null, "contradiction"],
    ["The tap drips", "conservatory", null, "unknown"],
  ])("%s, model: %s", async (text, written, room, roomMatch) => {
    const { turn } = await run(text, fakeBedrock(() => turnAnswer(draft(written))));
    expect(turn).toMatchObject({ kind: "draft", roomMatch, report: { room, description: text } });
  });

  test("an emergency carries the room without any model", async () => {
    const { turn, decidedBy } = await run("I smell gas in the kitchen", fakeBedrock(() => turnAnswer({})));
    expect(decidedBy).toBe("rules");
    expect(turn.kind === "emergency" && turn.report.room).toBe("kitchen");
  });

  test("so does the form after a failure", async () => {
    const { turn } = await run("The tap in the laundry drips", fakeBedrock(() => turnAnswer({})));
    expect(turn).toMatchObject({ kind: "form", report: { room: "laundry" } });
  });
});

describe("prompt cache", () => {
  const lookup = (usage = {}) => toolAnswer("findTickets", { category: "plumbing" }, usage);
  const setCache = (AI_PROMPT_CACHE: "off" | "5m" | "1h") =>
    vi.spyOn(config, "env").mockReturnValue({ ...settings, AI_PROMPT_CACHE });

  test.each(["5m", "1h"] as const)("%s: every step marks the end of the same start", async (ttl) => {
    setCache(ttl);
    const fake = fakeBedrock((call) => (call === 1 ? lookup() : turnAnswer(draft(null))));
    await run("tap drips", fake);
    expect(fake.sent).toHaveLength(2);
    for (const { system } of fake.sent) {
      expect(system).toHaveLength(2);
      expect(system[1]).toEqual({ cachePoint: { type: "default", ttl } });
    }
    const start = fake.sent.map(({ system, toolConfig }) => JSON.stringify([toolConfig, system]));
    expect(start[1]).toBe(start[0]);
  });

  test("off: no mark", async () => {
    setCache("off");
    const fake = fakeBedrock(() => turnAnswer(draft(null)));
    await run("tap drips", fake);
    expect(fake.sent[0].system).toHaveLength(1);
  });

  test("a brief is a single call, so it does not pay for writing a cache", async () => {
    const fake = fakeBedrock(() => briefAnswer({ headline: "a", summary: "b", openQuestions: [] }));
    const ticket = { id: "1", category: "plumbing" as const, severity: "routine" as const, triggers: [], timeZone: "America/Chicago", reports: [] };
    const store = { find: async () => undefined, save: async () => {} };
    await writeBrief(ticket, "vendor", async () => fake.chat, store, () => {});
    expect(fake.sent[0].system).toHaveLength(1);
  });

  test("the usage shows everything that was sent and what the cache did", async () => {
    const { usage } = await run(
      "tap drips",
      fakeBedrock((call) =>
        call === 1
          ? lookup({ inputTokens: 20, cacheWriteInputTokens: 5000 })
          : turnAnswer(draft(null), { inputTokens: 150, cacheReadInputTokens: 5000 }),
      ),
    );
    expect(usage).toEqual({ inputTokens: 10170, outputTokens: 120, cacheReadTokens: 5000, cacheWriteTokens: 5000 });
  });
});
