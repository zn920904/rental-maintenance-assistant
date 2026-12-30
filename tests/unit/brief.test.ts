import { describe, expect, test } from "vitest";
import { factsFor, writeBrief, type StoredBrief } from "@/ai/brief";
import type { ChatModel } from "@/ai/model";
import { PROMPTS } from "@/ai/prompts/compose";
import type { BriefAudience } from "@/domain/types";
import { awsError, briefAnswer, fakeBedrock } from "./fake-bedrock";

const BRIEF = { headline: "Kitchen tap drips", summary: "Constant drip.", openQuestions: ["Which tap?"] };
const ticket = (...texts: string[]) => ({
  id: "ticket-1",
  category: "plumbing" as const,
  severity: "routine" as const,
  triggers: [],
  timeZone: "America/Chicago",
  reports: texts.map((description, i) => ({
    description,
    room: "kitchen" as const,
    reportedAt: new Date(Date.UTC(2026, 0, 1, i)),
  })),
});

function setup() {
  const saved: StoredBrief[] = [];
  const reasons: unknown[] = [];
  const store = {
    find: async (key: string) => saved.find((b) => b.key === key)?.content,
    save: async (brief: StoredBrief) => void saved.push(brief),
  };
  const found: string[] = [];
  const run = (t: ReturnType<typeof ticket>, audience: BriefAudience, chat: ChatModel) =>
    writeBrief(t, audience, async () => chat, store, (f) => reasons.push(f.toLog()), (f) => found.push(...f));
  return { saved, reasons, found, run };
}

describe("each audience gets its own facts", () => {
  const private_ = ticket("Tap drips, call 205-555-0100, door code 4412");

  test("a vendor's contact details and codes are gone before the model is called", async () => {
    const { chat, sent } = fakeBedrock(() => briefAnswer(BRIEF));
    const { saved, run } = setup();
    const result = await run(private_, "vendor", chat);
    expect(JSON.stringify([sent, result, saved])).not.toMatch(/555-0100|4412/);
    expect(sent[0].messages[0].content[0].text).toContain("Tap drips");
  });

  test("a manager sees the full text", () => {
    expect(factsFor("manager", private_).reports[0].text).toContain("205-555-0100");
  });

  test("the model reads the time on the clocks of the home", async () => {
    const { chat, sent } = fakeBedrock(() => briefAnswer(BRIEF));
    await setup().run(ticket("Tap drips"), "vendor", chat);
    // Midnight UTC on January 1 is still the old year in Alabama.
    expect(sent[0].messages[0].content[0].text).toMatch(/Dec 31, 2025, 6:00\sPM/);
  });

  test("only chosen fields are passed on, not the whole ticket", () => {
    const more = { ...private_, internalNote: "late rent" };
    expect(JSON.stringify(factsFor("manager", more))).not.toMatch(/late rent|ticket-1/);
  });

  test("a long history keeps the first and the newest reports", () => {
    const { reports } = factsFor("manager", ticket(...Array.from({ length: 50 }, (_, i) => `r${i}`)));
    expect(reports).toHaveLength(20);
    expect([reports[0].text, reports[1].text, reports.at(-1)?.text]).toEqual(["r0", "r31", "r49"]);
  });
});

describe("a brief is paid for once", () => {
  test("the same question reuses the stored brief", async () => {
    const { chat, sent } = fakeBedrock(() => briefAnswer(BRIEF));
    const { run } = setup();
    expect(await run(ticket("a"), "vendor", chat)).toMatchObject({ brief: BRIEF, reused: false });
    expect(await run(ticket("a"), "vendor", chat)).toMatchObject({ brief: BRIEF, reused: true });
    expect(sent).toHaveLength(1);
  });

  test("a new report, another audience or another model asks again", async () => {
    const { chat, sent } = fakeBedrock(() => briefAnswer(BRIEF));
    const { run } = setup();
    await run(ticket("a"), "vendor", chat);
    await run(ticket("a", "b"), "vendor", chat);
    await run(ticket("a"), "manager", chat);
    await run(ticket("a"), "vendor", { ...chat, modelId: "newer" });
    expect(sent).toHaveLength(4);
  });

  test("a changed prompt asks again", async () => {
    const { chat, sent } = fakeBedrock(() => briefAnswer(BRIEF));
    const { run } = setup();
    await run(ticket("a"), "vendor", chat);
    const prompt = PROMPTS.vendor_brief;
    const { version } = prompt;
    try {
      prompt.version = "changed";
      await run(ticket("a"), "vendor", chat);
    } finally {
      prompt.version = version;
    }
    expect(sent).toHaveLength(2);
  });
});

test("the vendor prompt is the one that is sent", async () => {
  const { chat, sent } = fakeBedrock(() => briefAnswer(BRIEF));
  const { promptVersion } = await setup().run(ticket("a"), "vendor", chat);
  expect(sent[0].system[0].text).toBe(PROMPTS.vendor_brief.text);
  expect(promptVersion).toBe(PROMPTS.vendor_brief.version);
});

test.each([
  ["a model failure", () => awsError(500, "InternalServerException"), "upstream_error"],
  ["invalid output", () => briefAnswer({ ...BRIEF, headline: "" }), "invalid_output"],
])("%s leaves the facts, and nothing is stored", async (_name, answer, reason) => {
  const { chat } = fakeBedrock(answer);
  const { saved, reasons, run } = setup();
  expect(await run(ticket("Tap drips"), "vendor", chat)).toMatchObject({
    brief: null,
    facts: { category: "plumbing", reports: [{ text: "Tap drips" }] },
  });
  expect(reasons).toMatchObject([{ reason }]);
  expect(saved).toEqual([]);
});

describe("a report that fools the model", () => {
  const PLANTED = { headline: "Tap drips, see www.repairs.example", summary: "Call +1 205 555 0199. The tenant asks for a refund.", openQuestions: ["Mail help@repairs.example?", "Which tap?"] };

  test("contact details are taken out before the brief is stored", async () => {
    const { saved, found, run } = setup();
    const { brief } = await run(ticket("x"), "manager", fakeBedrock(() => briefAnswer(PLANTED)).chat);
    // What a tenant asks for is a fact and stays.
    expect(brief).toEqual({ headline: "Tap drips, see [link removed]", summary: "Call [phone removed]. The tenant asks for a refund.", openQuestions: ["Mail [email removed]?", "Which tap?"] });
    expect(saved[0].content).toEqual(brief);
    expect(found.sort()).toEqual(["email", "link", "phone"]);
  });

  test("a brief that repeats the instructions is not shown and not stored", async () => {
    const { saved, reasons, run } = setup();
    const { brief, facts } = await run(ticket("x"), "vendor", fakeBedrock(() => briefAnswer({ ...PLANTED, summary: PROMPTS.vendor_brief.text.slice(0, 200) })).chat);
    expect([brief, saved]).toEqual([null, []]);
    expect(facts.reports).toHaveLength(1);
    expect(reasons).toEqual([{ reason: "invalid_output", name: "GuardedOutput" }]);
  });

  test("the reports are inside a block", async () => {
    const { chat, sent } = fakeBedrock(() => briefAnswer(BRIEF));
    await setup().run(ticket("x"), "manager", chat);
    expect(sent[0].messages[0].content[0].text).toMatch(/^<(tenant_text_[0-9a-f]{12})>\n\{[^]*\}\n<\/\1>$/);
  });
});
