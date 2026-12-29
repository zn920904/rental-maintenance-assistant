import { signedIn } from "@/auth/signed-in";
import { offersFor } from "@/db/dispatches";
import { onlyAllow, route } from "@/http/handler";

// Jobs that the company of this user can take now
export const GET = route(async () => Response.json({ offers: await offersFor(await signedIn()) }));

export const { POST, PUT, PATCH, DELETE, OPTIONS } = onlyAllow("GET");
