# The Quicknote sync server in a container. From the repository root:
#
#   docker build -t quicknote-sync -f server/Dockerfile .
#   docker run -d --name quicknote-sync --restart unless-stopped \
#     -p 127.0.0.1:8787:8787 -v quicknote-sync:/data quicknote-sync
#
# The access key is printed in `docker logs quicknote-sync` on the first run
# (and kept in the volume), or set with -e QUICKNOTE_SYNC_KEY=…

FROM rust:1-slim-bookworm AS build
WORKDIR /src
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/src ./src
RUN cargo build --release --locked --bin quicknote-sync-server

FROM debian:bookworm-slim
RUN useradd --system --uid 10001 --home-dir /data quicknote \
  && mkdir -p /data && chown quicknote /data
COPY --from=build /src/target/release/quicknote-sync-server /usr/local/bin/quicknote-sync-server
USER quicknote
VOLUME /data
EXPOSE 8787
# 0.0.0.0 inside the container; publish the port on 127.0.0.1 (as above)
# and put a tunnel in front of it. Requests then come from Docker's gateway,
# so the tunnel's X-Forwarded-For is what tells clients apart (rate limits).
ENTRYPOINT ["quicknote-sync-server", "--data", "/data", "--bind", "0.0.0.0", "--port", "8787", "--trust-proxy"]
