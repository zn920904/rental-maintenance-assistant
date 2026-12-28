"use server";

import { env } from "@/config/env";
import { signIn, signOut } from ".";
import { REALMS, safeCallback } from "./identity";

export async function signInAction(form: FormData) {
  const realm = REALMS.find((r) => r === form.get("realm"));
  if (!realm) return;
  await signIn(realm, { redirectTo: safeCallback(form.get("callbackUrl"), env().APP_URL) });
}

export async function signOutAction() {
  await signOut({ redirectTo: "/sign-in" });
}
