import { loadEnvConfig } from "@next/env";

// NODE_ENV is "test" here, so this reads .env.test and skips .env.local.
loadEnvConfig(process.cwd());
