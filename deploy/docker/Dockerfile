# syntax=docker/dockerfile:1.7
# One image for every suite, the scheduler and the sink. The base image ships
# the browsers that match the pinned Playwright version, so keep the two in step.
ARG PLAYWRIGHT_VERSION=1.65.1
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble

ENV CI=1 \
    LOOKOUT_RUNS_DIR=/data/runs \
    LOOKOUT_WORKERS=2 \
    npm_config_update_notifier=false
WORKDIR /app
RUN npm install --global pnpm@10.30.3

# Manifests first: dependencies are reinstalled only when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/pw/package.json packages/pw/
COPY packages/cli/package.json packages/cli/
RUN pnpm install --frozen-lockfile

COPY . .
RUN mkdir -p /data/runs && chown -R pwuser:pwuser /data /app
USER pwuser
VOLUME /data

ENTRYPOINT ["pnpm", "--silent", "lookout"]
CMD ["run", "inspection", "--soft"]
