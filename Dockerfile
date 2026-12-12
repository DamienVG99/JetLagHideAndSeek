# Jet Lag Hide and Seek: statische Astro-site, geserveerd door nginx.
# De bouwstap draait op het platform van de bouwmachine (de uitvoer is gewoon
# HTML/JS), alleen de kleine nginx-laag wordt per architectuur gebouwd.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build

# Pad waarop de site draait. "/" voor een eigen (sub)domein.
ARG BASE_PATH=/
ARG SITE_URL=http://localhost
# Eigen Overpass-server (service "overpass" in stack.yml). De app probeert
# deze altijd eerst en valt anders terug op de publieke servers.
ARG PUBLIC_OVERPASS_URL=/overpass/api/interpreter
ENV BASE_PATH=$BASE_PATH SITE_URL=$SITE_URL PUBLIC_OVERPASS_URL=$PUBLIC_OVERPASS_URL

WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM nginxinc/nginx-unprivileged:alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/security-headers.conf /etc/nginx/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
    CMD wget -q --spider http://127.0.0.1:8080/healthcheck || exit 1
