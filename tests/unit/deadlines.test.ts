import { describe, expect, test } from "vitest";
import { DEADLINE_RULES, deadlinesFor } from "@/domain/deadlines";
import { JURISDICTIONS, SEVERITIES, type Jurisdiction, type Severity } from "@/domain/types";

const START = new Date("2026-01-01T00:00:00Z");
const hoursAfterStart = (date: Date) => (date.getTime() - START.getTime()) / 3_600_000;

function complete(jurisdiction: Jurisdiction, severity: Severity) {
  return deadlinesFor(jurisdiction, severity, START).find((d) => d.kind === "complete")!;
}

test.each(JURISDICTIONS.flatMap((j) => SEVERITIES.map((s) => [j, s] as const)))(
  "%s %s has both deadlines",
  (jurisdiction, severity) => {
    const kinds = deadlinesFor(jurisdiction, severity, START).map((d) => d.kind);
    expect(kinds).toEqual(["respond", "complete"]);
  },
);

describe("the earliest rule wins", () => {
  test("policy is earlier than the California rule", () => {
    const deadline = complete("US-CA", "routine");
    expect(deadline).toMatchObject({ basis: "policy", citation: null });
    expect(hoursAfterStart(deadline.dueAt)).toBe(21 * 24);
  });

  test("the Alabama rule is earlier than policy", () => {
    const deadline = complete("US-AL", "routine");
    expect(deadline).toMatchObject({ basis: "statute", ruleId: "al-notice-to-remedy" });
    expect(hoursAfterStart(deadline.dueAt)).toBe(14 * 24);
  });

  test("an emergency uses the company promise everywhere", () => {
    for (const jurisdiction of JURISDICTIONS) {
      expect(hoursAfterStart(complete(jurisdiction, "emergency").dueAt)).toBe(24);
    }
  });
});

test("every statute rule names its source", () => {
  for (const rule of DEADLINE_RULES.filter((r) => r.basis === "statute")) {
    expect(rule.citation, rule.id).toBeTruthy();
    expect(rule.sourceUrl, rule.id).toMatch(/^https:/);
  }
});

test("a missing rule is an error, not a missing deadline", () => {
  expect(() => deadlinesFor("US-CA", "routine", START, [])).toThrow("no respond deadline rule");
});
