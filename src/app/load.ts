import "server-only";
import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/auth/session";
import { ForbiddenError, NotFoundError } from "@/domain/errors";

export async function userOf(path: string) {
  return (await currentUser()) ?? redirect(`/sign-in?callbackUrl=${encodeURIComponent(path)}`);
}

// For pages, "not allowed" and "not found" look the same.
export async function orNotFound<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof ForbiddenError) notFound();
    throw err;
  }
}
