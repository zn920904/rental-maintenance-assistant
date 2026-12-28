import "server-only";
import { Problem } from "@/http/problem";
import { currentUser } from "./session";

// The first line of every API route. What the user may see is decided in src/db/access.ts.
export async function signedIn() {
  const user = await currentUser();
  if (!user) throw new Problem("sign_in_required", "sign in and send the request again");
  return user;
}
