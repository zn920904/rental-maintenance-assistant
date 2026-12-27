// When a vendor can come. A window is a time on the wall clock of the home, so it is worked out
// from calendar dates. Adding 24 hours to an instant is wrong on the two days the clocks change.

export type VisitWindow = { startsAt: Date; endsAt: Date };

const WINDOWS = [[8, 12], [13, 17]] as const; // hours
const WORK_DAYS = 5;
const LEAD_MS = 12 * 60 * 60 * 1000;

// A day on the calendar, kept as midnight UTC. It says nothing about a time zone.
type Day = Date;
const nextDay = (day: Day, days = 1): Day =>
  new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + days));

export function offeredWindows(timeZone: string, now: Date): VisitWindow[] {
  const offered: VisitWindow[] = [];
  // Today where the home is, not where the server is
  let day: Day = new Date(Math.floor(wallClock(now, timeZone) / 86_400_000) * 86_400_000);
  for (let workDays = 0; workDays < WORK_DAYS; day = nextDay(day)) {
    if (!isWorkDay(day)) continue;
    const windows = WINDOWS.map(([from, to]) => ({
      startsAt: zonedTime(day, from, timeZone),
      endsAt: zonedTime(day, to, timeZone),
    })).filter(({ startsAt }) => startsAt.getTime() - now.getTime() >= LEAD_MS);
    if (windows.length > 0) workDays++;
    offered.push(...windows);
  }
  return offered;
}

// The instant at which the clocks in this zone show the given hour. The first guess can be on the
// other side of a clock change, so the offset is looked up again there.
export function zonedTime(day: Day, hour: number, timeZone: string) {
  const wall = day.getTime() + hour * 3_600_000;
  const offsetAt = (instant: number) => wallClock(new Date(instant), timeZone) - instant;
  const guess = wall - offsetAt(wall);
  return new Date(wall - offsetAt(guess));
}

// What the clocks in the zone show, written as if it were UTC
function wallClock(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

export function isWorkDay(day: Day) {
  const weekday = day.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  // A fixed holiday on a weekend is observed on the nearest work day.
  const observed = (weekday === 1 && isFixedHoliday(nextDay(day, -1))) || (weekday === 5 && isFixedHoliday(nextDay(day)));
  return !observed && !isFixedHoliday(day) && !isFloatingHoliday(day);
}

const isFixedHoliday = (day: Day) => ["1/1", "7/4", "12/25"].includes(`${day.getUTCMonth() + 1}/${day.getUTCDate()}`);

// Rules instead of a list of dates, because a list ends without anybody noticing.
function isFloatingHoliday(day: Day) {
  const [month, date, weekday] = [day.getUTCMonth() + 1, day.getUTCDate(), day.getUTCDay()];
  if (month === 5) return weekday === 1 && date > 24; // Memorial Day
  if (month === 9) return weekday === 1 && date <= 7; // Labor Day
  if (month === 11) return weekday === 4 && date > 21 && date <= 28; // Thanksgiving
  return false;
}
