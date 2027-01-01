FROM golang:1.26.12-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ductdelta-server ./cmd/server && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ductdelta-worker ./cmd/worker && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/ductdelta-admin ./cmd/admin

FROM debian:bookworm-slim AS runtime
RUN apt-get -o APT::Update::Error-Mode=any update && \
    DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends --with-new-pkgs upgrade && \
    apt-get install -y --no-install-recommends ca-certificates tzdata && \
    rm -rf /var/lib/apt/lists/* && \
    useradd --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin ductdelta
COPY --from=build /out/ /usr/local/bin/
WORKDIR /opt/ductdelta
COPY scripts/seed-catalogue.json scripts/seed-catalogue.json
USER 10001:10001
EXPOSE 8080
CMD ["/usr/local/bin/ductdelta-server"]

# Fly's small deployment shares one Machine across the site, API and worker.
FROM node:24-bookworm-slim AS site-build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.1.3 --activate
COPY apps/site/package.json apps/site/pnpm-lock.yaml apps/site/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY apps/site/ ./
RUN pnpm build && pnpm prune --prod

FROM runtime AS fly
COPY --from=site-build /usr/local/bin/node /usr/local/bin/node
COPY --from=site-build /app/node_modules /app/node_modules
COPY --from=site-build /app/dist /app/dist
COPY --from=site-build /app/server.mjs /app/package.json /app/
COPY --from=caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 /usr/bin/caddy /usr/local/bin/caddy
COPY ops/fly/Caddyfile /etc/caddy/Caddyfile
COPY ops/fly/start.sh /usr/local/bin/start.sh
ENV HOST=127.0.0.1 PORT=8082 NODE_ENV=production HOME=/tmp
RUN node --version && caddy validate --config /etc/caddy/Caddyfile && bash -n /usr/local/bin/start.sh
CMD ["bash", "/usr/local/bin/start.sh"]

# Keep the default release image backend-only.
FROM runtime AS backend
