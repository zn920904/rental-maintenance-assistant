import * as z from "zod";

// What the page expects from the server about the visit of a ticket

const visit = z.object({ id: z.string(), startsAt: z.string(), endsAt: z.string() });
export type Visit = z.infer<typeof visit>;

const hold = visit.extend({ expiresAt: z.string() });
export type Hold = z.infer<typeof hold>;

const visitWindow = z.object({
  startsAt: z.string(),
  endsAt: z.string(),
  free: z.boolean(),
  // Later than the date by which the repair is due
  afterDeadline: z.boolean(),
});
export type VisitWindow = z.infer<typeof visitWindow>;

export const Options = z.object({ visit: visit.nullable(), hold: hold.nullable(), windows: z.array(visitWindow) });
export type Options = z.infer<typeof Options>;
export const Held = z.object({ hold });
export const Booked = z.object({ visit });
