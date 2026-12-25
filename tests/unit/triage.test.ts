import { describe, expect, test } from "vitest";
import { safetyInstructions, triage } from "@/domain/triage";
import type { Category, Jurisdiction, Trigger } from "@/domain/types";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const WINTER = new Date("2026-01-15T18:00:00Z");
const SUMMER = new Date("2026-07-15T18:00:00Z");

function run(description: string, answers: Partial<typeof SAFE> = {}, over = {}) {
  return triage({
    category: "other" as Category,
    description,
    safety: { ...SAFE, ...answers },
    jurisdiction: "US-CA" as Jurisdiction,
    timeZone: "America/Los_Angeles",
    now: WINTER,
    ...over,
  });
}

describe("safety answers", () => {
  test.each<[Trigger, Category]>([
    ["gas_smell", "gas"],
    ["flooding", "plumbing"],
    ["no_heat", "heating"],
    ["door_not_locking", "lock"],
    ["fire_or_electrical", "electrical"],
  ])("%s is an emergency even when the text says nothing", (trigger, category) => {
    expect(run("please help", { [trigger]: true })).toEqual({
      category,
      severity: "emergency",
      triggers: [trigger],
    });
  });

  test("keeps every trigger and puts the most dangerous one first", () => {
    const result = run("help", { flooding: true, gas_smell: true });
    expect(result).toMatchObject({ category: "gas", triggers: ["gas_smell", "flooding"] });
  });
});

describe("keywords catch an emergency when every answer is no", () => {
  test.each<[string, Trigger]>([
    ["I smell gas in the kitchen", "gas_smell"],
    ["it smells like rotten eggs", "gas_smell"],
    ["厨房有煤气味", "gas_smell"],
    ["Hay olor a gas", "gas_smell"],
    ["a burst pipe under the sink", "flooding"],
    ["Water is pouring from the ceiling", "flooding"],
    ["水管爆了", "flooding"],
    ["The heater is not working", "no_heat"],
    ["家里没有暖气", "no_heat"],
    ["The front door won't lock", "door_not_locking"],
    ["The door will not close", "door_not_locking"],
    ["门锁坏了", "door_not_locking"],
    ["The carbon monoxide detector is going off", "gas_smell"],
    ["Sparks came out of the outlet", "fire_or_electrical"],
    ["There is a burning smell near the panel", "fire_or_electrical"],
    ["It smells like burning", "fire_or_electrical"],
    ["Smoke is coming from the dryer", "fire_or_electrical"],
    ["The light switch shocked me", "fire_or_electrical"],
    ["The smoke alarm keeps going off", "fire_or_electrical"],
    ["插座冒烟了", "fire_or_electrical"],
    ["Huele a quemado", "fire_or_electrical"],
  ])("%s", (description, trigger) => {
    expect(run(description)).toMatchObject({ severity: "emergency", triggers: [trigger] });
  });

  test("prefers a false alarm to a missed emergency", () => {
    expect(run("There is no gas smell").severity).toBe("emergency");
  });

  test.each([
    "The kitchen tap drips",
    "The gas stove knob is loose",
    "A cupboard door is scratched",
    "The smoke detector needs a new battery",
    "The carbon monoxide detector needs a new battery",
    "The fireplace door is stuck",
    "A stove burner does not light",
  ])(
    "leaves an ordinary problem alone: %s",
    (description) => {
      expect(run(description).triggers).toEqual([]);
    },
  );
});

describe("heating season", () => {
  test("no heat in summer is urgent, not an emergency", () => {
    expect(run("cold", { no_heat: true }, { now: SUMMER })).toEqual({
      category: "heating",
      severity: "urgent",
      triggers: [],
    });
  });

  test("the season differs by jurisdiction", () => {
    const april = new Date("2026-04-15T18:00:00Z");
    expect(run("cold", { no_heat: true }, { now: april }).severity).toBe("emergency");
    expect(run("cold", { no_heat: true }, { now: april, jurisdiction: "US-AL" }).severity).toBe("urgent");
  });

  test("uses the month where the home is", () => {
    // Already 1 May in UTC, still 30 April in Los Angeles.
    const boundary = new Date("2026-05-01T05:00:00Z");
    expect(run("cold", { no_heat: true }, { now: boundary }).severity).toBe("emergency");
  });
});

test.each<[Category, string]>([
  ["electrical", "urgent"],
  ["appliance", "routine"],
])("without a trigger, %s is %s", (category, severity) => {
  expect(run("it is broken", {}, { category })).toMatchObject({ category, severity });
});

test("gives one instruction per trigger", () => {
  expect(safetyInstructions(["gas_smell", "flooding"])).toHaveLength(2);
  expect(safetyInstructions(["gas_smell"])[0]).toContain("Leave the home now");
});
