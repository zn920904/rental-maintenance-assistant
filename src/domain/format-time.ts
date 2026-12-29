// In the time zone of the home, not of the phone or the server.
export const formatTime = (at: string | Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(at));

export const isPast = (at: string | Date) => new Date(at) <= new Date();
