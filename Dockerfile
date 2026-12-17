FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-pip \
    ca-certificates \
  && pip3 install --no-cache-dir --break-system-packages yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json config.example.json ./
COPY src ./src
COPY web ./web
COPY scripts ./scripts

RUN mkdir -p data media temp logs

ENV NEXUS_HOST=0.0.0.0
ENV NEXUS_PORT=8788
EXPOSE 8788

CMD ["node", "src/index.js"]
