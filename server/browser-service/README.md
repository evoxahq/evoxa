# EVOXA Remote Playwright Browser Service

Optional headless Chromium backend service for EVOXA 8.4 deep autonomous web research.

## Security Controls
- Requires `Bearer <EVOXA_BROWSER_TOKEN>` on `/api/browse`, `/api/google-search`, and `/api/research`.
- Validates HTTP/HTTPS URLs and rejects loopback, LAN, link-local, and cloud metadata IPs (SSRF protection).
- Runs each request inside a fresh isolated incognito Playwright `BrowserContext` with downloads disabled.
- Detects CAPTCHA / anti-bot challenges without bypassing them and returns a clean `blocked: true` response.

## API Contracts
- `GET /health` -> `{ ok: true, engine: "playwright-chromium", timestamp }`
- `POST /api/browse` `{ url }` -> `{ ok: true, page: { url, title, publishedAt, updatedAt, text, links, retrievedAt } }`
- `POST /api/google-search` `{ query, region }` -> `{ ok: true, aiOverview, organicResults, retrievedAt }`
- `POST /api/research` `{ query, region, maxPages }` -> `{ ok: true, query, aiOverview, organicResults, pages, retrievedAt }`

## Setup & Deploy
```bash
cp .env.example .env
# Set a strong EVOXA_BROWSER_TOKEN
npm install --omit=dev
npx playwright install chromium
node server.js
```
Expose behind an HTTPS reverse proxy (Caddy/Nginx/Fly/Render), then enter its HTTPS URL and Bearer token under **Settings → Connected APIs & MCP → Remote Playwright Browser**.
