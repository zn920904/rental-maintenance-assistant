import "server-only";
import { eq } from "drizzle-orm";
import type { BriefStore } from "@/ai/brief";
import { db } from "./client";
import { ticketBriefs } from "./schema";

export const briefStore: BriefStore = {
  async find(key) {
    const [row] = await db()
      .select({ content: ticketBriefs.content })
      .from(ticketBriefs)
      .where(eq(ticketBriefs.key, key));
    return row?.content;
  },
  // Two requests at the same moment may both ask the model. The first answer is kept.
  async save(brief) {
    await db().insert(ticketBriefs).values(brief).onConflictDoNothing();
  },
};
