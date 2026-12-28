import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    // "server-only" throws in plain Node, where the tests run.
    alias: { "server-only": fileURLToPath(new URL("./tests/empty.ts", import.meta.url)) },
  },
  test: {
    setupFiles: ["./tests/load-env.ts"],
    // It imports "next/server" without the file ending, which only a bundler finds.
    server: { deps: { inline: ["next-auth"] } },
    projects: [
      { extends: true, test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      {
        extends: true,
        test: {
          name: "ui",
          environment: "jsdom",
          include: ["tests/ui/**/*.test.tsx"],
          setupFiles: ["./tests/ui/setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "db",
          include: ["tests/db/**/*.test.ts"],
          globalSetup: ["./tests/db/prepare-database.ts"],
          setupFiles: ["./tests/db/setup.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/{ai,auth,browser,config,db,dev-idp,domain,http,report,visit}/**"],
      reporter: ["text", "html"],
    },
  },
});
