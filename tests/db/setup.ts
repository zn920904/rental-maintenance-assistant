import { beforeEach, vi } from "vitest";
import { signInAs, TENANT } from "./users";

// Only the cookie is replaced. Who may see what is decided by the real code.
vi.mock("@/auth/session", () => import("./users"));
beforeEach(() => signInAs(TENANT));
