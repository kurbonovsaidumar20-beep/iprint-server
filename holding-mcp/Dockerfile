FROM node:22-slim
WORKDIR /app
COPY holding-mcp/package.json holding-mcp/package-lock.json ./
RUN npm ci --omit=dev
COPY holding-mcp/ ./
RUN mkdir -p /data
ENV PORT=8080 AUDIT_DB=/data/holding.db
EXPOSE 8080
CMD ["node","--disable-warning=ExperimentalWarning","server.js"]
