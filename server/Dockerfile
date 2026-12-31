# The Quicknote sync server in a container. From the repository root:
#
#   docker build -t quicknote-sync -f server/Dockerfile .
#   docker run -d --name quicknote-sync --restart unless-stopped \
#     -p 127.0.0.1:8787:8787 -v quicknote-sync:/data quicknote-sync
#
# The access key is printed in `docker logs quicknote-sync` on the first run
# (and kept in the volume), or set with -e QUICKNOTE_SYNC_KEY=…
#
# The image holds the web app too. It's off unless you ask for it, by adding
#   --web /usr/share/quicknote/web
# after the image's name. It asks for no key, so only do that behind a login:
# see docs/umbrel.md.

# The web app is the same for every processor, so it's built once, on the
# machine that does the building.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
COPY src-tauri/icons/ios ./src-tauri/icons/ios
ARG QUICKNOTE_VERSION=
RUN npx vite build --mode web
# The server sends the .gz beside a file to browsers that take it.
RUN find dist-web -type f -size +1k \
  \( -name '*.html' -o -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.json' -o -name '*.wasm' \) \
  -exec gzip -9 --keep {} +

FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/src ./src
RUN cargo build --release --locked --bin quicknote-sync-server

FROM debian:bookworm-slim
LABEL org.opencontainers.image.source=https://github.com/l12-krts/quicknote
RUN useradd --system --uid 10001 --home-dir /data quicknote \
  && mkdir -p /data && chown quicknote /data
COPY --from=build /src/target/release/quicknote-sync-server /usr/local/bin/quicknote-sync-server
COPY --from=web /src/dist-web /usr/share/quicknote/web
USER quicknote
VOLUME /data
EXPOSE 8787
# 0.0.0.0 inside the container; publish the port on 127.0.0.1 (as above)
# and put a tunnel in front of it. Requests then come from Docker's gateway,
# so the tunnel's X-Forwarded-For is what tells clients apart (rate limits).
ENTRYPOINT ["quicknote-sync-server", "--data", "/data", "--bind", "0.0.0.0", "--port", "8787", "--trust-proxy"]
