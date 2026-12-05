# The collector box: subscribes to the machines (read-only) and sends raw data out to Supabase.
# Works on arm64 (Pi, Mac mini) and amd64.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src/signals.ts src/signals.ts
COPY src/collector-box/ src/collector-box/
USER node
CMD ["node", "--experimental-strip-types", "--no-warnings", "src/collector-box/main.ts"]
