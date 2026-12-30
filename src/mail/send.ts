import "server-only";
import { createTransport } from "nodemailer";
import { env } from "@/config/env";

export type Mail = { id: string; to: string; subject: string; text: string };
export type SendMail = (mail: Mail) => Promise<void>;

// Another try cannot help, for example because the address does not exist.
export class MailRefusedError extends Error {
  name = "MailRefusedError";
}

// A mail server in the same task or on the same laptop. What is sent there never reaches a network.
const LOOPBACK = ["localhost", "127.0.0.1"];

const LIMIT_MS = 10_000;
// Longer than one try can last, so nobody else takes a mail that is being sent
export const MAIL_LEASE_MS = 60_000;

export async function sendMail({ id, to, subject, text }: Mail, limitMs = LIMIT_MS) {
  const { MAIL_URL, MAIL_FROM, APP_ENV, APP_URL } = env();
  const server = new URL(MAIL_URL);
  const transport = createTransport({
    host: server.hostname,
    port: Number(server.port) || (server.protocol === "smtps:" ? 465 : 587),
    secure: server.protocol === "smtps:",
    // Outside development, nothing leaves this machine without encryption.
    requireTLS: APP_ENV !== "development" && !LOOPBACK.includes(server.hostname),
    auth: server.username ? { user: decodeURIComponent(server.username), pass: decodeURIComponent(server.password) } : undefined,
    connectionTimeout: limitMs,
    greetingTimeout: limitMs,
    socketTimeout: limitMs,
  });
  try {
    // The same id at every try. A mail program that gets the message twice can show it once.
    await transport.sendMail({ messageId: `<${id}@${new URL(APP_URL).hostname}>`, from: MAIL_FROM, to, subject, text });
  } catch (err) {
    const { code, responseCode } = err as { code?: string; responseCode?: number };
    // Only what is wrong with this mail. A wrong password is wrong for all of them, and is our mistake.
    if (code === "EENVELOPE" && (!responseCode || responseCode >= 500)) throw new MailRefusedError(`refused with ${responseCode ?? "no code"}`);
    throw err;
  } finally {
    transport.close();
  }
}
