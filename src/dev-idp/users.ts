import type { Realm } from "@/auth/identity";

// Invented people for development. scripts/seed.ts gives them homes, properties and a company.
export type DevUser = { sub: string; name: string; about: string; role?: string };

export const DEV_USERS: Record<Realm, readonly DevUser[]> = {
  tenants: [
    { sub: "ada", name: "Ada", about: "tenant of Magnolia Court, unit 7" },
    { sub: "cleo", name: "Cleo", about: "Ada's roommate" },
    { sub: "bo", name: "Bo", about: "tenant of Bayview Flats, unit 2B" },
  ],
  staff: [
    { sub: "maya", name: "Maya", about: "manager of Magnolia Court", role: "manager" },
    { sub: "omar", name: "Omar", about: "manager of Bayview Flats", role: "manager" },
    { sub: "vic", name: "Vic", about: "plumber at Magic City Plumbing", role: "vendor" },
    { sub: "nia", name: "Nia", about: "new, without a role yet" },
  ],
};
