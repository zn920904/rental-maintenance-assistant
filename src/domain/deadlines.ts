import type { DeadlineBasis, DeadlineKind, Jurisdiction, Severity } from "./types";

// Response deadlines as data. A legal limit and a company promise are different things,
// so every rule says which one it is.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

type DeadlineRule = {
  id: string;
  version: number;
  jurisdiction?: Jurisdiction; // missing: applies everywhere
  severity?: Severity; // missing: applies to every severity
  kind: DeadlineKind;
  durationMs: number;
  basis: DeadlineBasis;
  citation?: string;
  sourceUrl?: string;
  // false until a person has compared a statute rule with the official text
  verified: boolean;
};

const policy = (
  severity: Severity,
  kind: DeadlineKind,
  durationMs: number,
): DeadlineRule => ({
  id: `policy-${severity}-${kind}`,
  version: 1,
  severity,
  kind,
  durationMs,
  basis: "policy",
  verified: true,
});

export const DEADLINE_RULES: readonly DeadlineRule[] = [
  policy("emergency", "respond", 1 * HOUR),
  policy("emergency", "complete", 24 * HOUR),
  policy("urgent", "respond", 24 * HOUR),
  policy("urgent", "complete", 3 * DAY),
  policy("routine", "respond", 2 * DAY),
  policy("routine", "complete", 21 * DAY),
  {
    // A presumption about what "a reasonable time" is, not a fixed limit.
    id: "ca-reasonable-time",
    version: 1,
    jurisdiction: "US-CA",
    kind: "complete",
    durationMs: 30 * DAY,
    basis: "statute",
    citation: "Cal. Civ. Code § 1942",
    sourceUrl: "https://leginfo.legislature.ca.gov",
    verified: false,
  },
  {
    // The time to fix a problem after written notice, before the tenant may end the lease.
    id: "al-notice-to-remedy",
    version: 1,
    jurisdiction: "US-AL",
    kind: "complete",
    durationMs: 14 * DAY,
    basis: "statute",
    citation: "Ala. Code § 35-9A-401",
    sourceUrl: "https://alison.legislature.state.al.us",
    verified: false,
  },
];

export type Deadline = {
  kind: DeadlineKind;
  dueAt: Date;
  ruleId: string;
  ruleVersion: number;
  basis: DeadlineBasis;
  citation: string | null;
  sourceUrl: string | null;
  verified: boolean;
};

// The earliest applicable rule wins, whether it comes from the law or from policy.
export function deadlinesFor(
  jurisdiction: Jurisdiction,
  severity: Severity,
  from: Date,
  rules: readonly DeadlineRule[] = DEADLINE_RULES,
): Deadline[] {
  return (["respond", "complete"] as const).map((kind) => {
    const [rule] = rules
      .filter(
        (r) =>
          r.kind === kind &&
          (r.jurisdiction ?? jurisdiction) === jurisdiction &&
          (r.severity ?? severity) === severity,
      )
      .sort((a, b) => a.durationMs - b.durationMs);
    if (!rule) throw new Error(`no ${kind} deadline rule for ${jurisdiction} ${severity}`);
    return {
      kind,
      dueAt: new Date(from.getTime() + rule.durationMs),
      ruleId: rule.id,
      ruleVersion: rule.version,
      basis: rule.basis,
      citation: rule.citation ?? null,
      sourceUrl: rule.sourceUrl ?? null,
      verified: rule.verified,
    };
  });
}
