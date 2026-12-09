FROM golang:1.26.11-bookworm AS build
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
