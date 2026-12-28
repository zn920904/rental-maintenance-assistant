import "server-only";
import type { User } from "./identity";
import { auth } from ".";

// Who sends this request, or null
export async function currentUser(): Promise<User | null> {
  return ((await auth())?.user as User | undefined) ?? null;
}
