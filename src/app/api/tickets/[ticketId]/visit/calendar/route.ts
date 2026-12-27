import { visitForCalendar } from "@/db/visits";
import { calendarFile } from "@/domain/calendar-file";
import { onlyAllow, route } from "@/http/handler";
import { idFrom } from "@/http/input";

type Ctx = RouteContext<"/api/tickets/[ticketId]/visit/calendar">;

// The booked visit as a file for the tenant's calendar
export const GET = route(async (_req, { params }: Ctx) => {
  const visit = await visitForCalendar(idFrom((await params).ticketId, "ticket"));
  return new Response(calendarFile(visit), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="repair-visit.ics"',
    },
  });
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
