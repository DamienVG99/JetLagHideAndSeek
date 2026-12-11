# Spelserver: Node draait de TypeScript direct (type stripping), geen bouwstap nodig.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 NODE_NO_WARNINGS=1

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
# Verzonnen voorbeeldbestanden; de echte kaarten en regels staan op het volume.
COPY examples ./examples

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
    CMD wget -q --spider http://127.0.0.1:3000/healthcheck || exit 1
CMD ["node", "src/main.ts"]
