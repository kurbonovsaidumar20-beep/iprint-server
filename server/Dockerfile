FROM node:22-slim
WORKDIR /app
COPY server/package.json ./
RUN npm install --omit=dev
COPY server/ ./
COPY index.html ./public/index.html
RUN mkdir -p /data
ENV PORT=8080 DB_FILE=/data/iprint.db
EXPOSE 8080
CMD ["node","--disable-warning=ExperimentalWarning","server.js"]
