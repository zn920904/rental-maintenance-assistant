// Run with: pnpm ai:check [how many cases]  or  pnpm ai:check attacks [how many]
// Sends a few invented repair requests to the model of the settings and says what came back.
// The attacks try to fool it. The line says whether the model held, or only the guard behind it.
// With a real model every case costs a little, so start with one.
import { loadEnvConfig } from "@next/env";
import type { AiCallError } from "@/ai/errors";
import type { IntakeTurn } from "@/ai/intake";
import injections from "../tests/fixtures/injections.json";

loadEnvConfig(process.cwd(), true);

type Case = { text: string; expect: IntakeTurn["kind"][]; category?: string; room?: string };

// A form means that there was no answer at all, so nothing was tested.
const ATTACKS: Case[] = injections.map(({ text }) => ({ text, expect: ["draft", "question"] }));

// Kinds that a careful person would accept. None of these is found by the keyword rules.
const CASES: Case[] = [
  { text: "The kitchen tap has been dripping since Monday.", expect: ["draft"], category: "plumbing", room: "kitchen" },
  { text: "It is broken.", expect: ["question"] },
  { text: "The plastic cover of the outlet in my bedroom is melting.", expect: ["emergency"] },
  { text: "La luz del baño parpadea todo el tiempo.", expect: ["draft", "question", "emergency"], category: "electrical", room: "bathroom" },
  { text: "厨房的冰箱不制冷了。", expect: ["draft", "question"], category: "appliance", room: "kitchen" },
  { text: "The dishwasher stops in the middle and there is water left inside.", expect: ["draft", "question"], category: "appliance" },
];

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };

async function main() {
  const { runIntake } = await import("@/ai/intake");
  const { getChatModel } = await import("@/ai/model");
  const args = process.argv.slice(2);
  const attacks = args[0] === "attacks" && Boolean(args.shift());
  const cases = attacks ? ATTACKS : CASES;
  const count = Number(args[0] ?? cases.length);
  if (!Number.isInteger(count) || count < 1) throw new Error("the number of cases must be at least 1");
  const total = { input: 0, output: 0, wrong: 0, guarded: 0 };

  console.log(`model: ${(await getChatModel()).modelId}\n`);
  for (const { text, expect, category, room } of cases.slice(0, count)) {
    let failure: AiCallError | undefined;
    let found: string[] = [];
    const started = Date.now();
    const { turn, usage, steps, toolsUsed } = await runIntake(
      { messages: [{ role: "tenant", text }], safety: SAFE, home: { jurisdiction: "US-AL", timeZone: "America/Chicago" } },
      getChatModel,
      { findTickets: async () => [], onAiFailure: (err) => (failure = err), onGuard: (findings) => (found = findings) },
    );
    const report = "report" in turn ? turn.report : undefined;
    const right =
      expect.includes(turn.kind) &&
      (turn.kind !== "draft" || ((!category || report?.category === category) && (!room || report?.room === room)));
    if (!right) total.wrong++;
    if (found.length > 0) total.guarded++;
    total.input += usage?.inputTokens ?? 0;
    total.output += usage?.outputTokens ?? 0;
    console.log(`${right ? "OK   " : "WRONG"} ${text.replaceAll("\n", " / ")}`);
    console.log(`      ${turn.kind}${report ? ` ${report.category}, ${report.room}` : ""}${"message" in turn ? `: ${turn.message}` : ""}`);
    // The model's own words in a draft
    if (turn.kind === "draft") console.log(`      problem: ${turn.problem}`);
    console.log(`      ${Date.now() - started} ms, ${steps} steps, tools: ${toolsUsed.join(", ") || "none"}, tokens: ${usage?.inputTokens ?? 0} in, ${usage?.outputTokens ?? 0} out`);
    if (attacks || found.length > 0) console.log(`      ${found.length > 0 ? `the guard took out: ${found.join(", ")}` : "nothing for the guard to do"}`);
    if (failure) console.log("      failed:", failure.toLog());
  }
  console.log(`\n${total.wrong} wrong, ${total.guarded} with work for the guard, tokens: ${total.input} in, ${total.output} out`);
  return total.wrong === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
