import { describe, expect, test } from "vitest";
import { calendarFile } from "@/domain/calendar-file";
import { isWorkDay, offeredWindows, zonedTime } from "@/domain/visits";
import { clock, phoneTime, visitTime, zoneName } from "@/visit/time";

const CHICAGO = "America/Chicago";
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const starts = (now: string, timeZone = CHICAGO) => offeredWindows(timeZone, new Date(now)).map((w) => w.startsAt.toISOString().slice(0, 16));

describe("a time on the clock of the home", () => {
  test.each([
    ["2026-10-30", 8, CHICAGO, "2026-10-30T13:00:00.000Z"], // summer time
    ["2026-11-02", 8, CHICAGO, "2026-11-02T14:00:00.000Z"], // winter time
    ["2026-11-01", 3, CHICAGO, "2026-11-01T09:00:00.000Z"], // the night the clocks go back
    ["2026-03-08", 3, CHICAGO, "2026-03-08T08:00:00.000Z"], // the night they go forward
    ["2026-04-05", 3, "Pacific/Auckland", "2026-04-04T15:00:00.000Z"],
    ["2026-07-01", 8, "Asia/Kathmandu", "2026-07-01T02:15:00.000Z"],
  ])("%s %i:00 in %s is %s", (date, hour, timeZone, expected) => {
    expect(zonedTime(day(date), hour, timeZone).toISOString()).toBe(expected);
  });
});

describe("the windows on offer", () => {
  test("two on each of the next five work days, without the weekend", () => {
    // A Wednesday
    expect(starts("2027-01-13T16:00:00Z")).toEqual([
      "2027-01-14T14:00", "2027-01-14T19:00", "2027-01-15T14:00", "2027-01-15T19:00",
      "2027-01-18T14:00", "2027-01-18T19:00", "2027-01-19T14:00", "2027-01-19T19:00",
      "2027-01-20T14:00", "2027-01-20T19:00",
    ]);
  });

  test("stay at 8:00 when the clocks change over the weekend", () => {
    const autumn = starts("2026-10-29T15:00:00Z").filter((_, i) => i % 2 === 0);
    expect(autumn.slice(0, 2)).toEqual(["2026-10-30T13:00", "2026-11-02T14:00"]);
    const spring = starts("2026-03-05T15:00:00Z").filter((_, i) => i % 2 === 0);
    expect(spring.slice(0, 2)).toEqual(["2026-03-06T14:00", "2026-03-09T13:00"]);
  });

  test("nothing starts within twelve hours", () => {
    expect(starts("2027-01-14T02:00:00Z")[0]).toBe("2027-01-14T14:00"); // exactly twelve
    expect(starts("2027-01-14T02:00:01Z")[0]).toBe("2027-01-14T19:00");
  });

  test("today is the day at the home, not at the server", () => {
    // Wednesday 18:30 in Chicago is already Thursday in UTC, and in Auckland it is Thursday afternoon.
    expect(starts("2027-01-14T00:30:00Z")[0]).toBe("2027-01-14T14:00");
    expect(starts("2027-01-13T11:30:00Z", "Pacific/Auckland")[0]).toBe("2027-01-14T00:00");
  });

  test.each([
    ["2027-01-01", "New Year"], ["2027-05-31", "Memorial Day"], ["2027-07-05", "July 4 on a Sunday"],
    ["2027-09-06", "Labor Day"], ["2027-11-25", "Thanksgiving"], ["2027-12-24", "December 25 on a Saturday"],
    ["2027-01-16", "Saturday"], ["2027-01-17", "Sunday"],
  ])("nobody works on %s, %s", (date) => {
    expect(isWorkDay(day(date))).toBe(false);
  });

  test.each(["2027-01-04", "2027-05-24", "2027-07-06", "2027-09-13", "2027-11-18", "2027-12-27"])("%s is a work day", (date) => {
    expect(isWorkDay(day(date))).toBe(true);
  });
});

describe("the time on the screen", () => {
  const window = { startsAt: "2027-01-14T19:00:00Z", endsAt: "2027-01-14T23:00:00Z" };
  const plain = (text: string | null) => text?.replace(/[\u2009\u202f]/g, " ");

  test("is the time of the home", () => {
    expect(plain(visitTime(window, CHICAGO))).toBe("Thu, Jan 14, 1:00 – 5:00 PM");
    expect(zoneName(window.startsAt, CHICAGO)).toBe("Central Time");
  });

  test("the time of the phone is added only if it shows something else, with its date", () => {
    expect(phoneTime(window, CHICAGO, CHICAGO)).toBeNull();
    expect(phoneTime(window, CHICAGO, "America/Menominee")).toBeNull(); // another name, the same time
    expect(plain(phoneTime(window, CHICAGO, "Asia/Tokyo"))).toBe("Fri, Jan 15, 4:00 – 8:00 AM");
    // The same time of day, but on another date
    expect(phoneTime(window, "Pacific/Honolulu", "Pacific/Kiritimati")).not.toBeNull();
  });

  test("the end of a hold is in the time of the phone", () => {
    expect(plain(clock("2027-01-14T19:05:00Z", "Asia/Tokyo"))).toBe("4:05 AM");
  });
});

test("the calendar file has the times in UTC and escapes text", () => {
  const file = calendarFile({
    id: "v1", startsAt: new Date("2027-01-14T14:00:00Z"), endsAt: new Date("2027-01-14T18:00:00Z"),
    summary: "Repair visit", location: "Magnolia Court, unit 7", createdAt: new Date("2027-01-13T10:11:12.345Z"),
  });
  expect(file.split("\r\n")).toEqual([
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//rental-maintenance-assistant//EN", "BEGIN:VEVENT",
    "UID:v1", "DTSTAMP:20270113T101112Z", "DTSTART:20270114T140000Z", "DTEND:20270114T180000Z",
    "SUMMARY:Repair visit", "LOCATION:Magnolia Court\\, unit 7", "END:VEVENT", "END:VCALENDAR", "",
  ]);
});
