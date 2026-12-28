import "server-only";
import { env, type Env } from "@/config/env";
import { DEV_CLIENT, devIdpEnabled, devIssuer } from "@/dev-idp/provider";
import { REALMS, type Realm } from "./identity";

export type ProviderSettings = { realm: Realm; issuer: string; clientId: string; clientSecret: string };

// The real providers from the settings, or the one for development. If there is neither, nobody
// can sign in. There is no way back to the test users.
export function providers(settings: Env = env(), devAllowed = devIdpEnabled(settings)): ProviderSettings[] {
  return REALMS.flatMap((realm) => {
    const real = realProvider(realm, settings);
    if (real) return [real];
    return devAllowed
      ? [{ realm, issuer: devIssuer(settings.APP_URL, realm), clientId: DEV_CLIENT.id, clientSecret: DEV_CLIENT.secret }]
      : [];
  });
}

function realProvider(realm: Realm, settings: Env): ProviderSettings | null {
  const [issuer, clientId, clientSecret] =
    realm === "tenants"
      ? [settings.TENANTS_ISSUER, settings.TENANTS_CLIENT_ID, settings.TENANTS_CLIENT_SECRET]
      : [settings.STAFF_ISSUER, settings.STAFF_CLIENT_ID, settings.STAFF_CLIENT_SECRET];
  return issuer && clientId && clientSecret ? { realm, issuer, clientId, clientSecret } : null;
}
