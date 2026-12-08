# 08 Local setup

## You need

- Git and a GitHub login with access to the private repo
- Node.js 24 (`.nvmrc`; nvm or fnm recommended)
- Docker Desktop (or Docker Engine) for the local PostgreSQL
- Later, stage 2 only: Ollama with a Qwen model

## Steps

```
git clone https://github.com/lukevforstman/worker-desk.git
cd worker-desk
nvm use                       # or: fnm use
npm ci
npm run check && npm test     # expect: typecheck clean, all contract tests pass
npm run test:baseline         # v0.3 reference: 15/15
cp .env.example .env          # fill LOCAL_PG_PASSWORD with any local-only value
docker compose up -d db       # PostgreSQL on 127.0.0.1:5432 only
docker compose ps             # db should be "healthy"
```

`.env` is git-ignored. Never put Meta tokens or real data in it until a work order says so.

## Running the old v0.3 demo (reference only)

```
node baseline/v0.3/server.mjs
```

Then open **http://127.0.0.1:8787** in the browser. Don't double-click `index.html`: opened as a file it shows "Failed to fetch". Stop with Ctrl+C.

## If something fails

Record the exact command and output in `ops/sessions/` and stop. Don't "fix" by changing contracts or skipping tests.
