import "server-only";
import { env } from "@/config/env";
import { claimMail, finishMail, mailFacts, retryMail } from "@/db/mails";
import { retryDelayMs } from "@/domain/dispatch";
import { MAIL_ATTEMPTS, MAIL_CAP_MS, writeMail } from "@/domain/mail";
import { MAIL_LEASE_MS, MailRefusedError, sendMail, type SendMail } from "./send";

// Sends one mail that is due. False: there was none.
//
// It can go out twice: when we stop after the server took it and before we wrote that down. The other
// way round, some would never go out, and nobody would come to an emergency.
export async function mailOnce(dispatchId?: string, send: SendMail = (mail) => sendMail(mail)) {
  const claim = await claimMail(MAIL_LEASE_MS, dispatchId);
  if (!claim) return false;
  const give = async (reason: string) => {
    console.error(`[${claim.id}] mail is dead after ${claim.attempts} tries: ${reason}`);
    await finishMail(claim, "dead", reason);
  };
  if (claim.attempts > MAIL_ATTEMPTS) {
    await give("the worker stopped");
    return true;
  }
  const { to, useful, ...facts } = await mailFacts(claim);
  if (!useful) {
    await finishMail(claim, "dropped");
    return true;
  }
  if (!to) {
    await give("no address");
    return true;
  }
  try {
    await send({ id: claim.id, to, ...writeMail(facts, env().APP_URL) });
  } catch (err) {
    // Codes only: the text of the server can repeat the address.
    const { name, code, responseCode } = err as { name?: string; code?: string; responseCode?: number };
    const reason = [code ?? name, responseCode].filter(Boolean).join(" ");
    if (err instanceof MailRefusedError) await give(err.message);
    else if (claim.attempts >= MAIL_ATTEMPTS) await give(reason);
    else {
      console.warn(`[${claim.id}] mail not sent, try ${claim.attempts}: ${reason}`);
      await retryMail(claim, retryDelayMs(claim.attempts, Math.random, MAIL_CAP_MS), reason);
    }
    return true;
  }
  await finishMail(claim, "sent");
  return true;
}
