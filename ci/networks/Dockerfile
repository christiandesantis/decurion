# A machine, a router and a relay for ci/networks.ts, all from one image.
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends iproute2 iptables curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o relay.tar.gz https://github.com/n0-computer/iroh/releases/download/v1.7.0/iroh-relay-v1.7.0-x86_64-unknown-linux-musl.tar.gz \
  && echo "5bae9cb4a5cc08a727d2dc8cb1572908daf1311db60daff863b60cb021f53704  relay.tar.gz" | sha256sum -c - \
  && tar -xzf relay.tar.gz -C /usr/local/bin && rm relay.tar.gz && find /usr/local/bin -name 'iroh-relay*'
CMD ["sleep", "infinity"]
