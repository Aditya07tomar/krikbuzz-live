# Deploy Krikbuzz Live

The [public deployment](https://krikbuzz-live-9pm2.onrender.com/) serves the frontend and API together on Render. The Node.js service runs as a non-root Docker user. PostgreSQL stores matches, accounts, sessions, chat and predictions. SQLite remains available for local development. Redis caches scores for five seconds and provides short-lived OTP and rate-limit records. PostgreSQL stays authoritative when Redis is unreachable. Cloudflare Pages is an optional separate front end.

On the existing Render service, add `OTP_FROM` and either `BREVO_API_KEY` or `RESEND_API_KEY` in Environment. Use a sender approved by that provider and save and deploy on the same service to keep its public URL. Render's free service blocks the standard SMTP ports, so use one of the HTTPS transports. Test delivery and verification from a real inbox. [Render free-service limits](https://render.com/docs/free#other-limitations)

```mermaid
flowchart LR
  Browser --> Pages[Cloudflare Pages]
  Pages -->|Same-origin API and SSE| Render[Render Node service]
  Browser -->|WSS| Render
  Render --> Neon[Neon PostgreSQL]
  Render --> Redis[Upstash Redis]
  Render --> Mail[Resend, Brevo or SMTP]
  Render --> Feed[Cricket providers]
```

## Publish the GitHub repository

The project already has a local `main` branch. The following creates a public repository under the connected account. Add your GitHub app installation to Render and Cloudflare when their dashboards request access.

```sh
gh auth login
gh repo create Aditya07tomar/krikbuzz-live --public
git remote add origin https://github.com/Aditya07tomar/krikbuzz-live.git
git push -u origin main
```

## Launch in dependency order

Choose the Cloudflare Pages project name first. The steps below assume `krikbuzz-live`, so you can enter the expected `https://krikbuzz-live.pages.dev` on Render before deploying Pages. If Cloudflare assigns another domain, update the Render origin in step 6.

1. **Neon.** Create a PostgreSQL project and use its pooled connection string as `DATABASE_URL=postgresql://USER:PASSWORD@HOST-pooler.REGION.aws.neon.tech/DATABASE?sslmode=require`. The app uses a pool of at most six connections, a 20-second idle timeout, and validated TLS. The Free plan compute scales to zero after inactivity. [Neon scale-to-zero documentation](https://neon.com/docs/introduction/scale-to-zero)
2. **Upstash.** Create a free Redis database and copy the TLS connection string as `REDIS_URL=rediss://default:PASSWORD@HOST.upstash.io:6379`. Monitor the monthly command and bandwidth limits if the service becomes busy. [Upstash Redis pricing](https://upstash.com/pricing/redis)
3. **Email.** In Resend, verify a sending subdomain, publish its SPF and DKIM records, configure DMARC, and create a sending key. Set `RESEND_API_KEY` and `OTP_FROM=Krikbuzz Live <verify@mail.example.com>`. The optional fallbacks are `BREVO_API_KEY` or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, and `SMTP_PASSWORD`. The sender must be approved by each configured transport. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)
4. **Render.** Link the GitHub repo through **New → Blueprint** and select [render.yaml](render.yaml). Keep `NODE_ENV=production` and enter `DATABASE_URL`, `REDIS_URL`, `RESEND_API_KEY` and `OTP_FROM`. Set `FRONTEND_URL=https://krikbuzz-live.pages.dev` and use the generated `OTP_SECRET`. Generate a separate `PROXY_SHARED_SECRET` with `openssl rand -hex 32`. Set the same value in Pages. Docker automatically runs database migrations before starting the server. Copy the Render service origin. [Render Blueprint reference](https://render.com/docs/blueprint-spec)
5. **Cloudflare Pages.** Connect the repo, set the build command to `npm run build` and the output directory to `dist`. Set `BACKEND_URL=https://YOUR-SERVICE.onrender.com` and `PROXY_SHARED_SECRET` in the Pages Function environment. Set `VITE_BACKEND_URL=https://YOUR-SERVICE.onrender.com` as a build variable so the browser can derive WSS. Leave `VITE_API_URL` empty for the same-origin API relay. CLI deployment from the repo root is `npm run build && npx wrangler pages deploy dist --project-name krikbuzz-live`, with the same runtime bindings on the Pages project. [Cloudflare Pages redirects](https://developers.cloudflare.com/pages/configuration/redirects/)
6. **Verify.** Set Render’s `FRONTEND_URL` to the exact Pages origin if it differs from step 4, then run `node scripts/verify-prod.mjs https://YOUR-PAGES.pages.dev https://YOUR-SERVICE.onrender.com`. Send a real OTP to a test mailbox and verify it before letting fans sign up. A browser may need a user gesture after navigation to resume sound. Test Android and iPhone on signed device builds.

Render’s free service sleeps after 15 minutes without inbound traffic. New requests can take about a minute to wake it. The app shows a wake-up status after three seconds. Fan data survives restarts in Neon. [Render Free service limits](https://render.com/docs/free)

### Direct API mode

Set the Pages build variable `VITE_API_URL=https://YOUR-SERVICE.onrender.com` and set `COOKIE_CROSS_SITE=1` on Render for cross-site cookies. Browser third-party cookie controls may prevent that mode from keeping users signed in. The Pages relay works with host-only `SameSite=Lax` cookies. With custom domains such as `app.example.com` and `api.example.com`, optional `COOKIE_DOMAIN=example.com` uses Lax cookies on the shared domain. Mutation requests must match the configured frontend origin.

## Run locally

```sh
npm ci
NODE_ENV=development npm start
npm run build
npm run lint
npm run typecheck
npm audit --audit-level=high
node --test --experimental-test-coverage test/*.test.mjs
npm run test:auth
npm run test:contract
npm run test:hubs
npm run test:roanuz
npx playwright install chromium --only-shell
npm run test:browser
docker build -t krikbuzz .
```

Development without a mail transport prints verification codes to the local server console. Configure `RESEND_API_KEY` and a verified `OTP_FROM` for inbox delivery. A provider rejection displays an inline error.

For local Postgres and Redis together, choose a URL-safe `POSTGRES_PASSWORD` and run `docker compose up --build`. The standalone schema command is `node --env-file-if-exists=.env server.mjs --migrate-only`.

## Security and verification

| Area | Control | Tests |
| --- | --- | --- |
| OTP and password storage | Browser-bound HMAC, five-minute TTL, five failed attempts, resend caps, Argon2id, production password screening | `test/auth.test.mjs`, `test/auth-contract.mjs`, `test/postgres.test.mjs` |
| Session revocation | HttpOnly secure cookies in production, 15-minute access tokens, hashed refresh rotation and reuse revocation | `test/auth.test.mjs`, `test/auth-contract.mjs` |
| Request isolation | Origin enforcement, allowlisted CORS, Zod validation, CSP, frame protection and body/frame limits | `protocol.mts`, `test/auth-contract.mjs`, `scripts/verify-prod.mjs` |
| Fan features | Match-scoped moderation, prediction locks, upstream ball IDs, ordered replay and cached fact selection for Ask | `test/real-fan.test.mjs`, `test/contract.mjs`, `test/roanuz-contract.mjs` |
| Browser geometry and controls | OTP, five widths, Ask validation, clipboard, popover bounds, sound persistence and cue deduplication | `test/browser.spec.mjs`, `test/live-controls.test.mjs` |

The TypeScript check covers the typed protocol boundary. ESLint, Node syntax checks and browser tests cover the JavaScript paths. Provider feed availability, live OTP inbox delivery, and free-tier cold-start time must be tested on the deployed domains.


## Verification record

| Command | Local result |
| --- | --- |
| `node scripts/build-pages.mjs` | Passed. Built the Pages output and generated an explicit WSS origin for a split deployment |
| `node --test --experimental-test-coverage test/*.test.mjs` | 26 passed, 0 failed. 83.78% line coverage, 69.90% branches, 80.12% functions in the instrumented modules |
| `node test/auth-contract.mjs` | Passed with SQLite, over a real local PostgreSQL TCP connection, and with separate frontend-origin cookies |
| `node test/contract.mjs` | Passed. 50 local WebSocket clients, 3 ms maximum observed fan-out and ordered reconnect replay |
| `node test/hubs.mjs` | Passed with a local Redis connection |
| `node test/redis-contract.mjs` | Passed expiry, atomic counters and disconnected fallback |
| `node test/roanuz-contract.mjs` | Passed. Two local SSE clients received the test delivery within 7 ms |
| `node --test test/postgres.test.mjs` | Passed using real local PostgreSQL over TCP |
| `playwright test` | 2 passed at 375, 390, 768, 1280 and 1440px, including OTP, search, Ask, sound and share |
| `eslint . --max-warnings=0`, `tsc --noEmit`, `npm audit --audit-level=high` | Passed. npm reported zero vulnerabilities |
| `docker build -t krikbuzz .`, `node scripts/verify-prod.mjs ...` | Pending a Docker runtime and deployed cloud endpoints |
