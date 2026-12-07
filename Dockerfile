# The deployed EXCEDENTE: the built site plus the live-run server of stage 06 (engine/live/server.py; runs need LIVE_RUNS=1).
# The real data the live runs train on (ONS, weather and the derived tables, ~1 GB) is not in git; it is
# fetched at build time from the repository's GitHub release (DATA_URL), packed by scripts/pack_live_data.sh.

FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html cliente.html tsconfig.json vite.config.ts ./
COPY src src
COPY public public
RUN npm run build

FROM python:3.9-slim
ARG DATA_URL=https://github.com/viniciosfernandess/excedente/releases/download/live-data-v1/live-data.tar.gz
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
RUN curl -fsSL "$DATA_URL" | tar -xz -C /app
COPY engine engine
COPY --from=web /app/dist dist
ENV PYTHONUNBUFFERED=1
CMD ["python", "-m", "engine.live.server"]
