# ParadisLabs Browser Runner — real Chromium for OpsHub.
#
# Build:  docker build -t opshub-browser-runner ./runner
# Run:    docker run -e RUNNER_TOKEN=... -p 8788:8788 opshub-browser-runner
#
# The image is a normal Node service with the Playwright Chromium and its system
# libraries installed. It needs no paid API: it runs on any host that gives you a
# container (local machine, owner server, or a free container tier).
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=8788 \
    RUNNER_STATE_DIR=/data \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

# Chromium + fonts (fontconfig is required or Chromium aborts on text layout).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates fonts-liberation fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

COPY package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund playwright@^1.65.2 \
 && npx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/*

COPY server.mjs ./server.mjs

VOLUME ["/data"]
EXPOSE 8788

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8788)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
