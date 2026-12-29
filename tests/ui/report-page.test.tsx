import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TRIGGERS } from "@/domain/types";
import { eventStream } from "@/http/sse";
import { ReportPage } from "@/report/report-page";
import { useReport } from "@/report/use-report";

const SAFE = { gas_smell: false, flooding: false, no_heat: false, door_not_locking: false, fire_or_electrical: false };
const REPORT = { category: "plumbing", room: "kitchen", description: "The tap drips", safety: SAFE };
const QUESTION = { kind: "question", message: "Which room is it?", quickReplies: ["Kitchen", "Bathroom"] };
const DRAFT = { kind: "draft", message: "I prepared a report.", relatedTicket: null, report: REPORT };
const ADVICE = "Leave the home now.";
const GAS = { category: "gas", safetyInstructions: [ADVICE], safety: { ...SAFE, gas_smell: true } };
const REPORTED = {
  safetyInstructions: [],
  ticket: { id: "abcdef12-0000", severity: "routine", deadlines: [{ kind: "respond", dueAt: "2099-12-28T18:00:00Z" }] },
};

type Handler = (body: unknown) => Response | Promise<Response>;
const json = (body: unknown, status = 200): Handler => () => Response.json(body, { status });
const problem = (status: number, code: string, extra = {}) => json({ type: `urn:rental-maintenance:problem:${code}`, ...extra }, status);
const answer = (turn: unknown, ...partials: string[]): Handler => () =>
  eventStream(new Request("http://test.local"), async (send) => {
    for (const message of partials) send("partial", { message });
    send("final", { messageId: crypto.randomUUID(), turn });
  });

const START = "POST /api/conversations";
const TURN = "POST /api/conversations/c1/turns/stream";
const PHOTOS = "POST /api/conversations/c1/photos";
const UPLOAD = "PUT https://bucket.test/x";
const COMPLETE = `${PHOTOS}/s1/complete`;
const READ = `${PHOTOS}/s1/reading`;
const LOAD = "GET /api/conversations/c1";
const SEND = "POST /api/reports";
const VISIT = "/api/tickets/abcdef12-0000/visit";

// A small and clean picture, which the page sends as it is
const LEAK = new File([readFileSync("tests/fixtures/photos/sink-leak.jpg")], "leak.jpg", { type: "image/jpeg" });
function preparePhotoRoutes(reading: Handler) {
  routes[PHOTOS] = [json({ id: "s1", upload: { url: "https://bucket.test/x", method: "PUT", headers: {} } }, 201)];
  routes[UPLOAD] = [() => new Response()];
  routes[COMPLETE] = [json({ id: "s1", status: "stored" })];
  routes[READ] = [reading];
}

// A server that answers each route with the prepared answers, one after another.
let routes: Record<string, Handler[]>;
let requests: { route: string; body: unknown }[];
const bodiesOf = (route: string) => requests.filter((r) => r.route === route).map((r) => r.body);

beforeEach(() => {
  requests = [];
  routes = { [START]: [json({ id: "c1", emergency: null }, 201)] };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const route = `${init.method ?? "GET"} ${url}`;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    requests.push({ route, body });
    const handler = routes[route]?.shift();
    if (!handler) throw new Error(`no answer prepared for ${route}`);
    return handler(body);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const HOME = { name: "Magnolia Court", unit: "7", timeZone: "Pacific/Auckland" };
const page = <ReportPage unitId="u1" home={HOME} />;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const messageBox = () => screen.findByLabelText<HTMLTextAreaElement>(/Describe the problem/);

async function answerSafety(user = userEvent.setup(), yes: string[] = []) {
  for (const group of screen.getAllByRole("group")) {
    const isYes = yes.some((words) => group.textContent?.includes(words));
    await user.click(within(group).getByLabelText(isYes ? "Yes" : "No"));
  }
  await user.click(button("Continue"));
  return user;
}
async function say(text: string, prepared: Handler[], ui = page) {
  routes[TURN] = prepared;
  render(ui);
  const user = await answerSafety();
  await user.type(await messageBox(), text);
  await user.click(button("Send"));
  return user;
}

describe("the way to a report", () => {
  test("safety questions, a question, a draft, the ticket", async () => {
    const user = await say("It is broken", [answer(QUESTION), answer(DRAFT)]);
    routes[SEND] = [json(REPORTED, 201)];
    await user.click(await screen.findByRole("button", { name: "Kitchen" }));
    expect(await screen.findByLabelText("What happened?")).toHaveProperty("value", "The tap drips");
    expect(screen.getByText("I prepared a report.")).toBeTruthy();
    expect(screen.getByLabelText("What is it about?")).toHaveProperty("value", "plumbing");
    await user.click(button("Send report"));
    await screen.findByText("Your report was sent");
    // In the time zone of the home, which is far from the ones of our computers
    expect(screen.getByText(/Dec 29, 2099, 7:00/)).toBeTruthy();

    expect(bodiesOf(START)).toEqual([{ unitId: "u1", safety: SAFE }]);
    expect(bodiesOf(TURN)).toMatchObject([{ text: "It is broken" }, { text: "Kitchen" }]);
    expect(bodiesOf(SEND)).toMatchObject([{ ...REPORT, unitId: "u1", conversationId: "c1" }]);
  });

  test("all five questions are asked, and none can be skipped", async () => {
    render(page);
    const groups = screen.getAllByRole("group");
    expect(groups).toHaveLength(TRIGGERS.length);
    const user = userEvent.setup();
    for (const group of groups.slice(1)) await user.click(within(group).getByLabelText("No"));
    expect(button("Continue")).toHaveProperty("disabled", true);
  });

  test("the plain form is always there, with the words that were written", async () => {
    const user = await say("The tap drips", [problem(404, "not_found")]);
    await screen.findByRole("button", { name: "Start again" });
    await user.click(button("Fill in the form instead"));
    expect(await screen.findByLabelText("What happened?")).toHaveProperty("value", "The tap drips");
    expect(button("Send report")).toHaveProperty("disabled", true); // the trade is missing
    await user.selectOptions(screen.getByLabelText("What is it about?"), "Water, taps, toilet, drains");
    expect(button("Send report")).toHaveProperty("disabled", false);
  });

  test("a similar open ticket has to be answered first", async () => {
    const relatedTicket = { id: "t9", status: "open", openedAt: "2026-12-20T10:00:00Z" };
    const user = await say("The tap drips", [answer({ ...DRAFT, relatedTicket })]);
    routes[SEND] = [json(REPORTED)];
    expect(await screen.findByRole("button", { name: "Send report" })).toHaveProperty("disabled", true);
    await user.click(screen.getByLabelText("Yes, the one from Dec 20, 2026"));
    await user.click(button("Send report"));
    await screen.findByText("Your report was sent");
    expect(bodiesOf(SEND)).toMatchObject([{ sameAs: "t9" }]);
  });

  test.each([
    ["2099-12-28T18:00:00Z", false],
    ["2020-12-28T18:00:00Z", true],
  ])("a date that has passed is not a promise: %s", async (dueAt, late) => {
    const user = await say("The tap drips", [answer(DRAFT)]);
    routes[SEND] = [json({ ...REPORTED, ticket: { ...REPORTED.ticket, deadlines: [{ kind: "complete", dueAt }] } }, 201)];
    await user.click(await screen.findByRole("button", { name: "Send report" }));
    await screen.findByText("Your report was sent");
    expect(Boolean(screen.queryByText(/overdue/))).toBe(late);
    expect(Boolean(screen.queryByText(/we are late/))).toBe(late);
  });

  test("a ticket that only the server knows is asked about too", async () => {
    const user = await say("The tap drips", [answer(DRAFT)]);
    const openTickets = [{ id: "t9", openedAt: "2026-12-20T10:00:00Z" }];
    routes[SEND] = [problem(409, "possible_duplicate", { openTickets }), json(REPORTED, 201)];
    await user.click(await screen.findByRole("button", { name: "Send report" }));
    await user.click(await screen.findByLabelText("No, this is a different problem"));
    await user.click(button("Send report"));
    await screen.findByText("Your report was sent");
    expect(bodiesOf(SEND)[1]).toMatchObject({ sameAs: "none" });
  });
});

describe("danger", () => {
  test("a yes shows the advice before anything is typed", async () => {
    routes[START] = [json({ id: "c1", emergency: GAS }, 201)];
    render(page);
    const user = await answerSafety(undefined, ["smell gas"]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(ADVICE);
    expect(document.activeElement).toBe(alert);
    await user.type(screen.getByLabelText("What happened?"), "Gas in the kitchen");
    routes[SEND] = [json({ ...REPORTED, safetyInstructions: [ADVICE] }, 201)];
    await user.click(button("Send emergency report"));
    await screen.findByText("Your report was sent");
    // The advice stays on the last page.
    expect(screen.getByRole("alert").textContent).toContain(ADVICE);
    expect(bodiesOf(SEND)).toMatchObject([{ category: "gas", safety: GAS.safety, description: "Gas in the kitchen" }]);
  });

  test("a photo of a danger does the same", async () => {
    render(page);
    const user = await answerSafety();
    preparePhotoRoutes(json({ readable: true, draftText: "Dark marks around an outlet.", emergency: GAS }));
    await user.upload(await screen.findByLabelText(/Add a photo/), LEAK);
    expect((await screen.findByRole("alert")).textContent).toContain(ADVICE);
    expect(screen.getByLabelText("What happened?")).toHaveProperty("value", "Dark marks around an outlet.");
  });
});

describe("when something goes wrong", () => {
  test("try again sends the same message, not a second one", async () => {
    const user = await say("The tap drips", [problem(503, "x"), answer(QUESTION)]);
    const again = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(again));
    await user.click(again);
    await screen.findByText("Which room is it?");
    const [first, second] = bodiesOf(TURN);
    expect(second).toEqual(first);
    expect(screen.getAllByText("The tap drips")).toHaveLength(1);
  });

  test("a tenant whose sign-in ended signs in elsewhere and goes on, and nothing is lost", async () => {
    const user = await say("The tap drips", [problem(401, "sign_in_required"), answer(DRAFT)]);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect([link.getAttribute("href"), link.getAttribute("target")]).toEqual(["/sign-in", "_blank"]);
    await user.click(button("Try again"));
    routes[SEND] = [problem(401, "sign_in_required"), json(REPORTED, 201)];
    await user.click(await screen.findByRole("button", { name: "Send report" }));
    expect((await screen.findByRole("alert")).textContent).toContain("You are signed out");
    await user.click(button("Send report"));
    await screen.findByText("Your report was sent");
  });

  test("a report that was not confirmed is sent again with the same id", async () => {
    const user = await say("The tap drips", [answer(DRAFT)]);
    routes[SEND] = [problem(503, "x"), json(REPORTED)];
    await user.click(await screen.findByRole("button", { name: "Send report" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not confirmed");
    await user.click(button("Send report"));
    await screen.findByText("Your report was sent");
    const [first, second] = bodiesOf(SEND);
    expect(second).toEqual(first);
  });

  test("a conversation that went on elsewhere is loaded, and the text comes back", async () => {
    const messages = [
      { id: "1", role: "tenant", text: "It leaks", turn: null },
      { id: "2", role: "assistant", text: "x", turn: QUESTION },
    ];
    routes[LOAD] = [json({ status: "open", messages })];
    await say("The tap drips", [problem(409, "turn_superseded")]);
    await screen.findByText("Which room is it?");
    expect(await messageBox()).toHaveProperty("value", "The tap drips");
    expect(requests.filter((r) => r.route === LOAD)).toHaveLength(1);
  });

  test("if it cannot be loaded there is still a way on", async () => {
    routes[LOAD] = [problem(500, "x")];
    await say("The tap drips", [problem(409, "turn_superseded")]);
    await screen.findByRole("button", { name: "Start again" });
    expect(button("Fill in the form instead")).toBeTruthy();
  });

  test("a failed start keeps the answers", async () => {
    routes[START] = [problem(503, "x"), json({ id: "c1", emergency: null }, 201)];
    render(page);
    const user = await answerSafety();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await messageBox();
    expect(bodiesOf(START)).toEqual(Array(2).fill({ unitId: "u1", safety: SAFE }));
  });
});

describe("while an answer is on its way", () => {
  test("the text grows on the screen, and typing goes on", async () => {
    let finish = () => {};
    const slow: Handler = () =>
      eventStream(new Request("http://test.local"), async (send) => {
        send("partial", { message: "Which ro" });
        await new Promise<void>((resolve) => (finish = resolve));
        send("final", { messageId: "a1", turn: QUESTION });
      });
    const user = await say("It is broken", [slow]);
    const growing = await screen.findByText("Which ro");
    // Otherwise a screen reader would read every piece.
    expect(screen.getByRole("log").contains(growing)).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("The assistant is thinking…");
    await user.type(await messageBox(), "in the kit");
    expect(button("Send")).toHaveProperty("disabled", true);
    finish();
    await screen.findByText("Which room is it?");
    expect(screen.queryByText("Which ro")).toBeNull();
    expect(await messageBox()).toHaveProperty("value", "in the kit");
  });

  test("only the replies to the last question are buttons", async () => {
    const user = await say("It is broken", [answer(QUESTION), answer({ ...QUESTION, message: "Which tap?", quickReplies: ["Sink"] })]);
    await user.click(await screen.findByRole("button", { name: "Kitchen" }));
    await screen.findByRole("button", { name: "Sink" });
    expect(screen.queryByRole("button", { name: "Kitchen" })).toBeNull();
  });

  test("the text of a photo waits for the tenant", async () => {
    render(page);
    const user = await answerSafety();
    preparePhotoRoutes(json({ readable: true, draftText: "Water under the sink.", emergency: null }));
    await user.type(await messageBox(), "Look:");
    await user.upload(screen.getByLabelText(/Add a photo/), LEAK);
    await waitFor(async () => expect(await messageBox()).toHaveProperty("value", "Look:\nWater under the sink."));
    expect(screen.getByRole("status").textContent).toContain("check it before you send it");
    expect(bodiesOf(TURN)).toEqual([]);
    expect(bodiesOf(UPLOAD)).toHaveLength(1);
  });

  test("the tenant sees which photos are sent and can remove them", async () => {
    render(page);
    const user = await answerSafety();
    preparePhotoRoutes(problem(503, "photo_not_read"));
    await user.upload(await screen.findByLabelText(/Add a photo/), LEAK);
    const list = await screen.findByRole("list", { name: "Photos for the repair team" });
    expect(list.textContent).toContain("leak.jpg");
    await user.type(await messageBox(), "The tap drips");
    routes[TURN] = [answer(DRAFT)];
    await user.click(button("Send"));
    await screen.findByText("Check your report");
    routes[SEND] = [problem(503, "x"), json(REPORTED, 201)];
    await user.click(button("Send report"));
    await screen.findByRole("alert");
    await user.click(button("Remove leak.jpg"));
    await user.click(button("Send report"));
    await screen.findByText("Your report was sent");
    expect(bodiesOf(SEND)).toMatchObject([{ photoIds: ["s1"] }, { photoIds: [] }]);
  });

  test("StrictMode does not send anything twice", async () => {
    await say("It is broken", [answer(QUESTION)], <StrictMode>{page}</StrictMode>);
    await screen.findByText("Which room is it?");
    expect(requests.map((r) => r.route)).toEqual([START, TURN]);
  });

  test("an answer for a conversation the tenant left is dropped", async () => {
    // Without the check it would become the answer to the first message of the next conversation.
    let old: (answer: Response) => void = () => {};
    routes[START].push(json({ id: "c1", emergency: null }, 201));
    routes[TURN] = [() => new Promise<Response>((resolve) => (old = resolve)), () => new Promise<Response>(() => {})];
    const { result } = renderHook(() => useReport("u1"));
    const start = async (id: string) => {
      act(() => {
        for (const trigger of TRIGGERS) result.current[1]({ type: "ANSWER", trigger, value: false });
        result.current[1]({ type: "START" });
      });
      await waitFor(() => expect(result.current[0].step).toBe("chat"));
      act(() => result.current[1]({ type: "TYPE", text: id }));
      act(() => result.current[1]({ type: "SEND", clientMessageId: id }));
    };
    await start("old");
    act(() => result.current[1]({ type: "RESET" }));
    await start("new");
    await act(async () => old(await answer(QUESTION, "Whi")(null)));
    expect(result.current[0]).toMatchObject({ step: "chat", messages: [], pending: { clientMessageId: "new", preview: null } });
  });
});

describe("the visit", () => {
  const at = (day: number, hour: number) => `2026-12-${day}T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const slot = (day: number, hour: number, change = {}) => ({
    startsAt: at(day, hour), endsAt: at(day, hour + 4), free: true, afterDeadline: false, ...change,
  });
  // Tuesday morning and Wednesday morning in Auckland
  const FIRST = slot(28, 19);
  const SECOND = slot(29, 19, { afterDeadline: true });
  const TAKEN = slot(30, 19, { free: false });
  const HOLD = { id: "h1", startsAt: FIRST.startsAt, endsAt: FIRST.endsAt, expiresAt: "2026-12-27T10:05:00Z" };
  const times = (change = {}) => json({ visit: null, hold: null, windows: [FIRST, SECOND, TAKEN], ...change });
  const LOAD_TIMES = `GET ${VISIT}`;
  const HOLD_TIME = `PUT ${VISIT}/hold`;
  const CONFIRM = `POST ${VISIT}`;

  async function report(result: unknown = REPORTED) {
    const user = await say("The tap drips", [answer(DRAFT)]);
    routes[SEND] = [json(result, 201)];
    await user.click(await screen.findByRole("button", { name: "Send report" }));
    await screen.findByText("Your report was sent");
    return user;
  }
  const first = () => screen.findByRole<HTMLInputElement>("radio", { name: /^Tue, Dec 29/ });

  test("arrow keys reserve nothing, Continue holds, Confirm books", async () => {
    routes[LOAD_TIMES] = [times()];
    routes[HOLD_TIME] = [json({ hold: HOLD })];
    routes[CONFIRM] = [json({ visit: HOLD }, 201)];
    const user = await report();
    (await first()).focus();
    await user.keyboard(" {ArrowDown}{ArrowUp}");
    expect((await first()).checked).toBe(true);
    expect(bodiesOf(HOLD_TIME)).toEqual([]);

    await user.click(button("Continue"));
    const confirm = await screen.findByRole("button", { name: "Confirm visit" });
    expect(document.activeElement).toBe(confirm);
    expect(screen.getByText(/It is not booked yet/)).toBeTruthy();
    await user.click(confirm);
    await screen.findByText("Your visit is booked");
    expect(bodiesOf(HOLD_TIME)).toEqual([{ startsAt: FIRST.startsAt }]);
    expect(bodiesOf(CONFIRM)).toEqual([{ holdId: "h1" }]);
    expect(screen.getByRole("link", { name: "Add to my calendar" }).getAttribute("href")).toBe(`${VISIT}/calendar`);
  });

  test("a time says if it is taken, late, or shown by another clock on the phone", async () => {
    routes[LOAD_TIMES] = [times()];
    await report();
    expect((await first()).parentElement?.textContent).toMatch(/your time/); // no test computer is in Auckland
    expect(screen.getByText(/New Zealand Time/)).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^Thu, Dec 31.*Not available/ })).toHaveProperty("disabled", true);
    expect(screen.getByRole("radio", { name: /^Wed, Dec 30.*After the repair due date/ })).toHaveProperty("disabled", false);
  });

  test("a time that somebody else took has to be chosen again", async () => {
    routes[LOAD_TIMES] = [times()];
    routes[HOLD_TIME] = [problem(409, "window_taken")];
    const user = await report();
    await user.click(await first());
    await user.click(button("Continue"));
    expect((await screen.findByRole("alert")).textContent).toContain("Somebody else");
    expect(await first()).toMatchObject({ disabled: true, checked: false });
    expect(button("Continue")).toHaveProperty("disabled", true);
  });

  test("a hold that ended leads back to a fresh list", async () => {
    routes[LOAD_TIMES] = [times(), times()];
    routes[HOLD_TIME] = [json({ hold: HOLD })];
    routes[CONFIRM] = [problem(409, "hold_expired")];
    const user = await report();
    await user.click(await first());
    await user.click(button("Continue"));
    await user.click(await screen.findByRole("button", { name: "Confirm visit" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not held for you any more");
    expect(bodiesOf(LOAD_TIMES)).toHaveLength(2);
  });

  test("a confirmation that failed is sent again with the same hold", async () => {
    routes[LOAD_TIMES] = [times()];
    routes[HOLD_TIME] = [json({ hold: HOLD })];
    routes[CONFIRM] = [problem(503, "x"), json({ visit: HOLD })];
    const user = await report();
    await user.click(await first());
    await user.click(button("Continue"));
    await user.click(await screen.findByRole("button", { name: "Confirm visit" }));
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByText("Your visit is booked");
    expect(bodiesOf(CONFIRM)).toEqual([{ holdId: "h1" }, { holdId: "h1" }]);
  });

  test("another time can be chosen, and the held one is still marked", async () => {
    routes[LOAD_TIMES] = [times(), times({ hold: HOLD })];
    routes[HOLD_TIME] = [json({ hold: HOLD })];
    const user = await report();
    await user.click(await first());
    await user.click(button("Continue"));
    await user.click(await screen.findByRole("button", { name: "Choose another time" }));
    expect((await first()).checked).toBe(true);
    expect(screen.getByText(/Held for you until/)).toBeTruthy();
  });

  test("a list that failed to load can be loaded again", async () => {
    routes[LOAD_TIMES] = [problem(503, "x"), times()];
    const user = await report();
    await user.click(await screen.findByRole("button", { name: "Load the times again" }));
    await first();
  });

  test("an emergency is not asked for a time", async () => {
    await report({ ...REPORTED, ticket: { ...REPORTED.ticket, severity: "emergency" } });
    expect(screen.queryByText("When can we come?")).toBeNull();
    expect(bodiesOf(LOAD_TIMES)).toEqual([]);
  });
});
