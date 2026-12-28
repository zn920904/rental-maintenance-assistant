import { foldText } from "./clean-text";
import { TRIGGERS, type Category, type Jurisdiction, type Severity, type Trigger } from "./types";

// Emergency triage. It never calls a model, so it also works when no model is available.

// Yes/no questions that every tenant answers. They are the primary signal:
// keywords miss paraphrases, other languages and photo-only reports.
export type SafetyAnswers = Record<Trigger, boolean>;
// For judging a text on its own
export const NO_DANGER = Object.fromEntries(TRIGGERS.map((t) => [t, false])) as SafetyAnswers;

type EmergencyRule = { category: Category; keywords: RegExp; instructions: string };

// In order of danger: the first match decides the category.
// Keywords are a second signal and prefer false alarms: "no gas smell" also matches.
const EMERGENCY_RULES: Record<Trigger, EmergencyRule> = {
  // Also covers carbon monoxide: the first response is the same.
  gas_smell: {
    category: "gas",
    keywords:
      /smell\w*\s+(of\s+|like\s+)?gas|gas\s+(smell|leak|odou?r)|rotten eggs?|煤气|燃气|olor a gas|fuga de gas|carbon monoxide(?!\s+(alarm|detector))|(carbon monoxide|\bco)\s+(alarm|detector)\s+(is\s+|keeps\s+)?(going off|sounding|beeping)|一氧化碳/i,
    instructions:
      "Leave the home now. Do not use switches, phones or flames inside. Call the gas utility or 911 from outside.",
  },
  fire_or_electrical: {
    category: "electrical",
    // A smoke detector with an empty battery or a stuck fire door is not a fire.
    keywords:
      /\bsmok(e|ing)\b(?!\s+(detector|alarm))|\b(on fire|fire)\b(?!\s*(place|alarm|detector|door|escape|extinguisher))|(smoke|fire)\s+(detector|alarm)\s+(is\s+|keeps\s+)?(going off|sounding)|\bflames\b|burn(ing|t)\s+(smell|odou?r|plastic)|smell\w*\s+(\w+\s+)?burn|\bspark(s|ed|ing)?\b|(electric(al)?|got an?|gave me an?)\s+shock|\bshocked\s+(me|my|him|her)\b|着火|起火|冒烟|烧焦|焦味|火花|漏电|触电|incendio|fuego|(?<!detector de )\bhumo\b|chispas|(huele|olor) a quemado/i,
    instructions:
      "If there is fire, smoke or a burning smell, get everyone out and call 911 from outside. Do not touch the outlet or appliance, and never put water on an electrical fire.",
  },
  flooding: {
    category: "plumbing",
    keywords:
      /flood|burst pipe|pipe\s+(has\s+)?burst|water\s+(is\s+)?(pouring|gushing|everywhere)|淹|爆管|水管爆|inundaci|inundad/i,
    instructions:
      "Shut off the water if you can do it safely. Stay away from water near outlets or appliances.",
  },
  no_heat: {
    category: "heating",
    keywords:
      /no heat\b|heat(er|ing)?\s+(is\s+)?(not working|broken|out|dead)|furnace\s+(is\s+)?(not working|broken|out|dead)|没有?暖气|暖气坏|sin calefacci/i,
    instructions: "Do not heat the home with an oven, a grill or a generator.",
  },
  door_not_locking: {
    category: "lock",
    keywords:
      /(door|lock)\s+(\w+\s+)?(won'?t|will not|doesn'?t|does not|can'?t|cannot)\s+(\w+\s+)?(lock|latch|close)|broken\s+(door\s+)?lock|lock\s+(is\s+)?broken|门锁坏|锁不上|锁坏/i,
    instructions: "If someone may have entered the home, leave and call 911.",
  },
};

// Months in which missing heat counts as an emergency. Company policy, not law.
const HEATING_SEASON: Record<Jurisdiction, readonly number[]> = {
  "US-CA": [11, 12, 1, 2, 3, 4],
  "US-AL": [11, 12, 1, 2, 3],
};

const URGENT_CATEGORIES: readonly Category[] = ["gas", "heating", "lock", "electrical"];

type TriageInput = {
  category: Category;
  description: string;
  safety: SafetyAnswers;
  jurisdiction: Jurisdiction;
  timeZone: string;
  now: Date;
};

export type Triage = { category: Category; severity: Severity; triggers: Trigger[] };

export function triage(input: TriageInput): Triage {
  // Stored messages from before texts were cleaned can still hide a word like "smoke".
  const words = foldText(input.description);
  const triggers = (Object.keys(EMERGENCY_RULES) as Trigger[]).filter(
    (trigger) =>
      (input.safety[trigger] || EMERGENCY_RULES[trigger].keywords.test(words)) &&
      (trigger !== "no_heat" || inHeatingSeason(input)),
  );

  if (triggers.length > 0) {
    return { category: EMERGENCY_RULES[triggers[0]].category, severity: "emergency", triggers };
  }
  // Missing heat outside the season is not an emergency, but it is still a heating problem.
  const category = input.safety.no_heat ? "heating" : input.category;
  return { category, severity: URGENT_CATEGORIES.includes(category) ? "urgent" : "routine", triggers };
}

export type Emergency = { category: Category; safetyInstructions: string[]; safety: SafetyAnswers };

// What a tenant must see at once, and the answers that keep the report an emergency.
export function emergencyOf(input: Omit<TriageInput, "category">): Emergency | null {
  const { category, severity, triggers } = triage({ ...input, category: "other" });
  if (severity !== "emergency") return null;
  const safety = { ...input.safety, ...Object.fromEntries(triggers.map((t) => [t, true])) };
  return { category, safetyInstructions: safetyInstructions(triggers), safety };
}

function inHeatingSeason({ jurisdiction, timeZone, now }: TriageInput) {
  // The month where the home is, not where the server is.
  const month = new Intl.DateTimeFormat("en-US", { timeZone, month: "numeric" }).format(now);
  return HEATING_SEASON[jurisdiction].includes(Number(month));
}

export const safetyInstructions = (triggers: readonly Trigger[]) =>
  triggers.map((trigger) => EMERGENCY_RULES[trigger].instructions);
