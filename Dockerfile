# ─────────────────────────────────────────────────────────────
# Dockerfile — Geo-Spatial Search API Backend (Node.js)
# ─────────────────────────────────────────────────────────────

FROM node:20-alpine AS base

WORKDIR /app

# Install dependencies first (layer caching)
COPY package.json ./
RUN npm install --production

# Copy application source
COPY src/ ./src/

# Expose application port
EXPOSE 3000

# Health check
HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=5 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/health || exit 1

# Start the application
CMD ["node", "src/index.js"]
