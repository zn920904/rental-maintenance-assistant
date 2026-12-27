// A file that calendar apps can open (RFC 5545).

type Entry = { id: string; startsAt: Date; endsAt: Date; summary: string; location: string; createdAt: Date };

// In UTC, because a time with a zone name also needs the rules of that zone in the file.
const utc = (date: Date) => `${date.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
const escaped = (text: string) => text.replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");

export const calendarFile = ({ id, startsAt, endsAt, summary, location, createdAt }: Entry) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//rental-maintenance-assistant//EN",
    "BEGIN:VEVENT",
    `UID:${id}`, // the same visit replaces itself when it is added twice
    `DTSTAMP:${utc(createdAt)}`,
    `DTSTART:${utc(startsAt)}`,
    `DTEND:${utc(endsAt)}`,
    `SUMMARY:${escaped(summary)}`,
    `LOCATION:${escaped(location)}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
