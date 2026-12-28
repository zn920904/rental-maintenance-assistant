import type { User } from "@/auth/identity";

export const TENANT: User = { id: "tenants:test", name: "Ada", role: "tenant" };
export const ROOMMATE: User = { id: "tenants:roommate", name: "Cleo", role: "tenant" };
export const STRANGER: User = { id: "tenants:stranger", name: "Bo", role: "tenant" };
export const MANAGER: User = { id: "staff:manager", name: "Maya", role: "manager" };
export const VENDOR: User = { id: "staff:vendor", name: "Vic", role: "vendor" };

// tests/db/setup.ts makes the routes ask here who is signed in.
let current: User | null = TENANT;
export const currentUser = async () => current;
export const signInAs = (user: User | null) => {
  current = user;
};
