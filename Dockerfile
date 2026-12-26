# Multi-stage static PWA build for Cadre on hyperion k3s (non-root, readOnlyRootFilesystem).
FROM node:22.14-alpine3.21 AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27.4-alpine3.21 AS runner

USER 101
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/nginx-security-headers.inc /etc/nginx/snippets/security-headers.inc
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 8080
