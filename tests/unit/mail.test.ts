import { afterEach, describe, expect, test, vi } from "vitest";
import * as config from "@/config/env";
import { retryDelayMs } from "@/domain/dispatch";
import { MAIL_ATTEMPTS, MAIL_CAP_MS, writeMail, type MailFacts } from "@/domain/mail";
import { MailRefusedError, sendMail } from "@/mail/send";
import { fakeSmtp } from "./fake-smtp";

const FACTS: MailFacts = {
  kind: "offer",
  category: "plumbing",
  severity: "emergency",
  property: "Magnolia Court",
  unit: "7",
  timeZone: "America/Chicago",
  ticketId: "5d75472d-0000-4000-8000-000000000000",
  expiresAt: new Date("2026-12-28T21:31:00Z"),
};
const MAIL = { id: "0b9b2ad6-1111-4111-8111-111111111111", to: "jobs@magic-city.example", subject: "New job", text: "Hello\n" };

describe("the text", () => {
  test("a company learns what and until when, in the time of the home, but not which unit", () => {
    const { subject, text } = writeMail(FACTS, "https://app.example");
    expect(subject).toBe("New job: plumbing, emergency, at Magnolia Court");
    expect(text).toContain("by Dec 28, 2026, 3:31 PM.");
    expect(text).toContain("https://app.example/\n");
    expect(subject + text).not.toMatch(/unit|5d75472d/);
  });

  test("the property office gets the unit and the way to the ticket", () => {
    const { subject, text } = writeMail({ ...FACTS, kind: "no_company", expiresAt: null }, "https://app.example");
    expect(subject).toBe("No company found: plumbing, emergency, at Magnolia Court, unit 7");
    expect(text).toContain("Please call a company yourself.");
    expect(text).toContain(`https://app.example/tickets/${FACTS.ticketId}`);
  });
});

test("trying takes three quarters of an hour at most", () => {
  const waits = Array.from({ length: MAIL_ATTEMPTS - 1 }, (_, i) => retryDelayMs(i + 1, () => 0.999999, MAIL_CAP_MS));
  expect(Math.round(waits.reduce((a, b) => a + b) / 60_000)).toBe(47);
});

describe("sending", () => {
  let server: Awaited<ReturnType<typeof fakeSmtp>>;
  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });
  const start = async (options?: Parameters<typeof fakeSmtp>[0], change: Partial<config.Env> = {}) => {
    server = await fakeSmtp(options);
    const real = config.env();
    vi.spyOn(config, "env").mockReturnValue({ ...real, MAIL_URL: server.url, ...change });
  };

  test("every try has the same message id", async () => {
    await start();
    await sendMail(MAIL);
    await sendMail(MAIL);
    expect(server.mails).toHaveLength(2);
    for (const { from, to, data } of server.mails) {
      expect({ from, to }).toEqual({ from: "repairs@rental.example", to: MAIL.to });
      expect(data).toContain(`Message-ID: <${MAIL.id}@localhost>`);
      expect(data).toContain("Subject: New job");
    }
  });

  test("outside development, only a server on this machine gets mail without encryption", async () => {
    await start({}, { APP_ENV: "staging" });
    await sendMail(MAIL);
    expect(server.mails).toHaveLength(1);
    // An address that also leads here, but does not say so
    const elsewhere = server.url.replace("127.0.0.1", "0.0.0.0");
    vi.mocked(config.env).mockReturnValue({ ...config.env(), MAIL_URL: elsewhere });
    server.commands.length = 0;
    await expect(sendMail(MAIL)).rejects.toThrow();
    expect(server.commands).not.toContain("MAIL");
  });

  test.each([
    ["the address does not exist", { RCPT: "550 no such user jobs@magic-city.example" }, true],
    ["the mailbox is busy", { RCPT: "451 try again" }, false],
    ["the server is busy", { DATA: "421 too much" }, false],
  ])("%s", async (_name, replies, refused) => {
    await start({ replies });
    const error = await sendMail(MAIL).catch((err) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof MailRefusedError).toBe(refused);
    if (refused) expect(error.message).toBe("refused with 550");
  });

  test("a wrong password is no fault of the mail", async () => {
    await start({ replies: { EHLO: "250 AUTH PLAIN", AUTH: "535 wrong password" } });
    vi.mocked(config.env).mockReturnValue({ ...config.env(), MAIL_URL: server.url.replace("//", "//user:p%40ss@") });
    const error = await sendMail(MAIL).catch((err) => err);
    expect(server.commands).toContain("AUTH");
    expect(error).toMatchObject({ code: "EAUTH" });
    expect(error).not.toBeInstanceOf(MailRefusedError);
  });

  test("nobody is there", async () => {
    await start();
    await server.close();
    const error = await sendMail(MAIL).catch((err) => err);
    expect(error).toMatchObject({ code: expect.stringMatching(/ESOCKET|ECONNECTION|ECONNREFUSED/) });
    expect(error).not.toBeInstanceOf(MailRefusedError);
    await start();
  });

  test("a server that says nothing is given up", async () => {
    await start({ hang: true });
    await expect(sendMail(MAIL, 100)).rejects.toMatchObject({ code: "ETIMEDOUT" });
  });
});
