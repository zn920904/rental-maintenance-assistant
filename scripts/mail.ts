import { loadEnvConfig } from "@next/env";

// Load the .env files before any module reads process.env.
loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");

// pnpm mail                  what is waiting, sent and dead
// pnpm mail --retry          tries all dead mail again, after the cause is fixed
// pnpm mail --retry <id>     tries one
async function main([flag, id]: string[]) {
  if (flag && flag !== "--retry") throw new Error("usage: pnpm mail [--retry [id]]");
  if (id && !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("the id of a mail is a UUID");
  const { db } = await import("@/db/client");
  const { countMails, deadMails, retryDeadMails } = await import("@/db/mails");
  if (flag) console.log(`${await retryDeadMails(id)} dead mail(s) wait again. The worker sends them.`);
  const { waiting = 0, sent = 0, dropped = 0, dead = 0 } = await countMails();
  console.log(`${waiting} waiting, ${sent} sent, ${dropped} dropped, ${dead} dead`);
  for (const mail of await deadMails()) {
    console.log(`  ${mail.id}  ${mail.kind}  after ${mail.attempts} tries: ${mail.lastError}  ${mail.finishedAt!.toISOString()}`);
  }
  await db().$client.end();
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
