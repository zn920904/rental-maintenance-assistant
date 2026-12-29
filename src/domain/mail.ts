import { formatTime } from "./format-time";
import type { Category, Severity } from "./types";

// offer: a company is asked. no_company: a person has to look for one.
export const MAIL_KINDS = ["offer", "no_company"] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

// dropped: not worth sending any more. dead: we could not send it, and a person decides what happens.
export const MAIL_STATUSES = ["waiting", "sent", "dropped", "dead"] as const;

// Between a few minutes and three quarters of an hour of trying, because chance decides about each
// delay. A short outage passes, and a wrong address does not come back for ever.
export const MAIL_ATTEMPTS = 12;
export const MAIL_CAP_MS = 15 * 60_000;

export type MailFacts = {
  kind: MailKind;
  category: Category;
  severity: Severity;
  property: string;
  unit: string;
  timeZone: string;
  ticketId: string;
  expiresAt: Date | null;
};

// Mail is stored in places that we do not control. So it says that there is something to look at, and
// the words of the tenant stay behind the sign-in.
export function writeMail({ kind, category, severity, property, unit, timeZone, ticketId, expiresAt }: MailFacts, appUrl: string) {
  const link = (path: string) => new URL(path, appUrl).href;
  if (kind === "offer") {
    return {
      subject: `New job: ${category}, ${severity}, at ${property}`,
      text: `There is a new job for your company: ${category}, ${severity}, at ${property}.

Please accept or decline it by ${formatTime(expiresAt!, timeZone)}. After that we ask the next company.

${link("/")}
`,
    };
  }
  return {
    subject: `No company found: ${category}, ${severity}, at ${property}, unit ${unit}`,
    text: `We asked every company for this repair, and none of them took it: ${category}, ${severity}, at ${property}, unit ${unit}.

Please call a company yourself.

${link(`/tickets/${ticketId}`)}
`,
  };
}
