import "server-only";
import NextAuth from "next-auth";
import { authConfig } from "./config";

// A function, so the settings are read with the first request and not during the build.
export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
