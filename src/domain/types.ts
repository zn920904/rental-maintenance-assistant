// Values shared by the rules, the database enums and the API schemas.

export const JURISDICTIONS = ["US-CA", "US-AL"] as const;
export type Jurisdiction = (typeof JURISDICTIONS)[number];

export const CATEGORIES = [
  "gas",
  "plumbing",
  "heating",
  "lock",
  "electrical",
  "appliance",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

// What each trade covers. The assistant reads this, and a new trade without an entry does not compile.
export const CATEGORY_GUIDE: Record<Category, string> = {
  gas: "gas pipes, gas meters, gas connections",
  plumbing: "taps, sinks, toilets, showers, drains, leaks, hot water",
  heating: "radiators, boilers, furnaces, thermostats, air conditioning",
  lock: "door and window locks, keys",
  electrical: "outlets, switches, lights, breakers",
  appliance: "refrigerators, ovens, stoves, dishwashers, washers, dryers",
  other: "walls, floors, windows, pests and everything else",
};

// Ordered from least to most severe.
export const SEVERITIES = ["routine", "urgent", "emergency"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const TRIGGERS = [
  "gas_smell",
  "flooding",
  "no_heat",
  "door_not_locking",
  "fire_or_electrical",
] as const;
export type Trigger = (typeof TRIGGERS)[number];

// Staff who get a summary of a ticket
export const BRIEF_AUDIENCES = ["manager", "vendor"] as const;
export type BriefAudience = (typeof BRIEF_AUDIENCES)[number];

export const DEADLINE_KINDS = ["respond", "complete"] as const;
export type DeadlineKind = (typeof DEADLINE_KINDS)[number];

export const DEADLINE_BASES = ["statute", "policy"] as const;
export type DeadlineBasis = (typeof DEADLINE_BASES)[number];

// Longest text of one report, in characters.
export const MAX_DESCRIPTION = 10_000;

export const isMoreSevere = (a: Severity, b: Severity) =>
  SEVERITIES.indexOf(a) > SEVERITIES.indexOf(b);
