# --- Stage 1: Base & Dependencies ---
FROM oven/bun:1.4.4-alpine AS deps
WORKDIR /app

# libc6-compat / git for compatibility with native & git dependencies
RUN apk add --no-cache libc6-compat git

# Copy lockfile and package configuration
COPY package.json bun.lock ./

# Install dependencies using Bun's frozen-lockfile for consistency
RUN bun install --frozen-lockfile

# --- Stage 2: Application Builder ---
FROM oven/bun:1.4.4-alpine AS builder
WORKDIR /app

# Copy installed dependencies and source code
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Set environment variables for the build phase
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# Build the Next.js application (reads .env generated in CI)
RUN bun run build

# --- Stage 3: Production Runner ---
FROM oven/bun:1.4.4-alpine AS runner
WORKDIR /app

RUN apk add --no-cache curl

LABEL org.opencontainers.image.title="Kitsune" \
  org.opencontainers.image.source="https://github.com/dovakiin0/Kitsune.git" \
  org.opencontainers.image.vendor="kitsunee.moe"

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# Create a non-root system user for security
RUN addgroup -g 1001 -S nodejs
RUN adduser -S nextjs -u 1001

# Copy static assets and the standalone distribution build
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Switch to the non-root user
USER nextjs

EXPOSE 3000

# Start the standalone server using Bun's runtime
CMD ["bun", "server.js"]
