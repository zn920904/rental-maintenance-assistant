# One image with everything that runs: the web server, the worker and the jobs around them.
#   web      node server.js              (default)
#   worker   node jobs/worker.cjs
#   migrate  node jobs/migrate.cjs
# It holds no settings and no secrets. They come from the environment when a container starts.

FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
# Only these files decide about the packages, so a change in the code does not install them again.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm build:jobs

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3001 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
# Owned by root, so the app cannot change its own code
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/dist/jobs ./jobs
COPY --from=build /app/drizzle ./drizzle
# Who signs the certificates of Amazon RDS in this region. Public, and used only if DATABASE_URL names it.
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/us-east-2/us-east-2-bundle.pem ./rds-ca.pem
USER node
EXPOSE 3001
CMD ["node", "server.js"]
