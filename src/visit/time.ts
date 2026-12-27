// A visit happens at the home, so its clock comes first. The clock of the phone is only added,
// with its own date, if it shows something else.

type Range = { startsAt: string; endsAt: string };

const DAY = { weekday: "short", month: "short", day: "numeric" } as const;
const TIME = { hour: "numeric", minute: "2-digit" } as const;

const range = ({ startsAt, endsAt }: Range, timeZone?: string) =>
  new Intl.DateTimeFormat("en-US", { ...DAY, ...TIME, timeZone }).formatRange(new Date(startsAt), new Date(endsAt));

export const visitTime = (window: Range, timeZone: string) => range(window, timeZone);

export function phoneTime(window: Range, timeZone: string, phoneZone?: string) {
  const here = range(window, phoneZone);
  return here === range(window, timeZone) ? null : here;
}

export const zoneName = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" })
    .formatToParts(new Date(iso))
    .find((part) => part.type === "timeZoneName")?.value ?? timeZone;

// How long a time is held is about this screen, so it is in the time of the phone.
export const clock = (iso: string, phoneZone?: string) =>
  new Intl.DateTimeFormat("en-US", { ...TIME, timeZone: phoneZone }).format(new Date(iso));
