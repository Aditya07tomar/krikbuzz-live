# Krikbuzz Live deployment

The web app, OTP and session storage, replay, and prediction settlement run on Node.js 24.8+ with a persistent SQLite database. Redis provides hub wakeups and is checked by readiness in production. Use one host for the database volume. The current persistence layer does not implement the Postgres deployment or a shared database across independent hosts.

## Environment

| Setting | Purpose |
| --- | --- |
| `NODE_ENV=production` | Enables startup validation, Secure cookies, HSTS, and breached-password screening |
| `FRONTEND_URL` | Canonical HTTPS browser origin, without a trailing slash |
| `DB_PATH` | SQLite path on a writable persistent volume, such as `/data/krikbuzz.sqlite` |
| `REDIS_URL` | Redis endpoint, preferably private or TLS-protected |
| `OTP_SECRET` | At least 32 bytes of high-entropy input. Generate with `openssl rand -hex 32` |
| `RESEND_API_KEY` | Resend sending key for the verified domain |
| `OTP_FROM` | Verified From address, such as `Krikbuzz Live <verify@scores.example.com>` |
| `TRUSTED_PROXY_IP` | Optional exact address of the directly connected reverse proxy. Configure that proxy to overwrite `X-Real-IP` |
| `GEMINI_API_KEY` | Enables AI moderation and commentary selection. Grounded score answers use recorded match data |
| `APNS_*`, `VAPID_*` | Optional device delivery and web-push settings. See the [native setup](README.md) |
| `ROANUZ_API_KEY`, `ROANUZ_MATCH_MAP` | Optional licensed scoreboard push. Local fan-out measurements do not include any free provider delay |

Authentication uses database-backed opaque tokens. There is no JWT signing key. Keep the app port private behind the HTTPS reverse proxy. Pass the origin host through, disable response buffering for SSE, and support the WebSocket upgrade. Forward and bound the connection timeouts for long-lived streams.

## Before allowing traffic

1. Set the environment through deployment secrets. Keep production email, AI, push and Redis credentials out of the repo.
2. Configure the sending domain in Resend. Publish the exact SPF and DKIM records Resend provides, then add DMARC for the domain. Start with reporting and confirm alignment before tightening enforcement. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)
3. Back up the persistent database. Apply idempotent schema updates with `node --env-file-if-exists=.env server.mjs --migrate-only`. With Compose, run `docker compose run --rm krikbuzz node server.mjs --migrate-only`.
4. Start the app and check `/health` for process liveness and `/ready` for persistence and Redis connection readiness.
5. Send a verification code to a real mailbox, check expiration and resend, and confirm SPF, DKIM and DMARC alignment in the received headers. Smoke-test PWA offline, Android overlay permissions and a signed iPhone build on devices.

## Security and verification

| Area | Control | Files | Verification |
| --- | --- | --- | --- |
| OTP lifecycle | Browser-bound HMAC, constant-time verification, 5-minute expiry, single use, five-attempt lock, separate email and IP send limits | `auth.mjs` | `test/auth.test.mjs`, `test/auth-contract.mjs` |
| Password storage and screening | Argon2id with random salt, legacy hashes migrated on login, padded hash-prefix screening on production signup and reset | `auth.mjs` | Password storage and migration paths covered by auth and legacy contracts. A live screening request was not tested with a real password |
| Session revocation | Secure HttpOnly same-site cookies in production, 15-minute access, hashed rotating refresh tokens, family revocation on reuse | `auth.mjs`, `server.mjs` | Replay, logout and reset tested in both auth suites |
| Request isolation | Same-origin enforcement for writes and websocket origins, explicit CORS, strict production auth and engagement schemas, body and websocket frame limits, security headers | `server.mjs`, `protocol.mts` | Critical policy headers, cross-origin rejection, input sizes and auth gating asserted in the HTTP suite |
| Prediction integrity | Server-delivery lock, atomic write, unique per-user/over key, late pick voiding when timestamp supplied | `real-fan.mjs` | Unit tests and the 50-client contract |
| Chat and match analyst | Verified sessions for sending or asking, plain-text chat, moderation, throttles and per-user answer quota | `real-fan.mjs`, `ai.mjs`, `public/fan.js` | Moderation, rate limit and access checks. Live Gemini verification needs a key |
| Live data | Allowlisted source URLs, response timeouts, short TTL, failure backoff, upstream delivery IDs, one sequenced presentation snapshot | `real-cricket.mjs`, `real-fan.mjs`, `public/matches.js` | Parser and ranking tests, real India–Sri Lanka API check, WebSocket replay and two-hub contract |

## Test commands

```sh
npm ci
npm run lint
npm run typecheck
npm audit --audit-level=high
node --test --experimental-test-coverage test/*.test.mjs
npm run test:auth
npm run test:contract
npm run test:hubs
npm run test:roanuz
npx playwright install chromium
npm run test:browser
docker build -t krikbuzz .
```

The strict TypeScript check covers `protocol.mts`. The JavaScript app also has lint and syntax checks. The desktop and mobile-sized Playwright scenario is registered in CI. Live transactional mail, Redis across hosts, Docker runtime and signed mobile overlays require environment or device verification.

### Local verification record

| Command | Result |
| --- | --- |
| `node --test --experimental-test-coverage test/*.test.mjs` | 20 passed, 0 failed. 79.97% statements by line, 68.98% branches, 77.64% functions in the instrumented modules |
| `node test/auth-contract.mjs` | Passed signup, email verification, origin and size validation, rotation, reuse revocation, login and logout |
| `node test/contract.mjs` | Passed. 50 concurrent local WebSocket clients, 8 ms maximum observed fan-out, ordered replay on reconnect |
| `node test/hubs.mjs` | Passed with SQLite recovery polling across two local server processes |
| `node test/roanuz-contract.mjs` | Passed. Two SSE subscribers received the test delivery within 20 ms |
| `npm audit --audit-level=high` | 0 vulnerabilities reported |
| `eslint . --max-warnings=0`, `tsc --noEmit` | Passed |
| `node server.mjs --migrate-only` | Passed against an in-memory database |
| `playwright test --list` | One browser scenario discovered. Browser execution was not verified |
