# Container image for recording Journey projects on a Linux host or CI job.
#
# Build from the repository root:
#   docker build -f docker/Dockerfile -t journey-demo .
# Run with a mounted project and output directory:
#   docker run --rm -v "$PWD:/work" journey-demo --ci record /work/demo.journey.json --out /work/artifacts
#
# The image uses the slim Debian Node runtime, installs FFmpeg and the Chromium
# runtime libraries, installs the Playwright browser once into a shared path,
# and runs the CLI as the unprivileged `node` user.

FROM node:22-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH

RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

WORKDIR /journey
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /journey
COPY --from=build /journey /journey

RUN set -eux; \
  pnpm --filter @journey/core exec playwright install --with-deps chromium; \
  chmod -R a+rX /ms-playwright

USER node
WORKDIR /work
ENTRYPOINT ["node", "/journey/apps/cli/dist/bin.js"]
CMD ["--help"]
