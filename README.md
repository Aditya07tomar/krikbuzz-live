# Krikbuzz Live

Follow real cricket scores, upcoming fixtures, and recent results, with replay, predictions, fan chat, and grounded Ask on covered fixtures.

## Local match

Node.js 24 is sufficient for the core service. Start it with:

~~~sh
node --env-file-if-exists=.env server.mjs
~~~

Open the [live match board](http://127.0.0.1:3000). The SQLite file lives at `data/krikbuzz.sqlite`. Set `DB_PATH` to use a separate file. Docker Compose is another local option with `docker compose up --build`.

Copy [.env.example](.env.example) to `.env` to configure credentials. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before starting to seed an admin account. Signups are always fans. Set `GEMINI_API_KEY` for Gemini commentary selection, moderation, question intent, and innings highlights. The app can run locally with deterministic commentary, a word filter, and common scorecard questions when no key is configured.

For background wicket alerts in supported browsers, run `npm install`, generate VAPID keys with `npx web-push generate-vapid-keys`, and set the three `VAPID_*` variables. Sign in and enable **Wicket alerts** from the account menu. Without VAPID, local browser notifications require the match to remain open in a background tab. On a public deployment use HTTPS, set `COOKIE_SECURE=1`, and mount a persistent volume. The reverse proxy must forward WebSocket upgrades.

## Real match coverage

The match board and batting and bowling scorecards use public ESPN score data. The backend targets a shared check every three seconds during live play and broadcasts changes over Server-Sent Events. The public feed needs no API key in the local setup. Every viewer shares that upstream check. While a live match page is open, the server also follows ESPN's match-specific endpoint, shares that request across viewers, and respects its cache headers. It uses the fresher score when available. Updates depend on when ESPN publishes them. The board prioritizes major international tournaments and national-team fixtures ahead of domestic matches, and shows the last successful response when ESPN is unavailable. Upcoming fixtures and results cover the provider’s current scoreboard window. Real match pages offer scorecards, pinning, replay, predictions, chat, Ask, and innings highlights. Recorded deliveries and completed-over totals come from ESPN’s match play-by-play feed. Fixtures with no recorded deliveries display an empty replay. Reconnects can request delivery replay over WebSocket with `/ws?matchId=<fixture>&since=<seq>`; the web client also uses server-sent events for live chat and delivery updates. Prediction windows close on the first recorded ball and use provider delivery timestamps where available. The internal simulator is off by default and can be enabled for contract testing with `ENABLE_DEMO=1`.

Companions follow a real featured match by default. Copy a match page URL with `?match=espn-…` to follow that specific fixture. On iPhone, a Live Activity requires a match in progress and APNs configuration. Add `APNS_KEY` (the .p8 contents), `APNS_KEY_ID`, `APNS_TEAM`, and `APNS_BUNDLE` to server secrets. Sign the containing app and widget extension with the same Apple developer team. The app must be installed and Live Activities enabled. Android needs its app installed and the user’s first-time Display over other apps permission; it needs no service key.

### Licensed Roanuz push feed

Krikbuzz can accept Roanuz match snapshots and individual deliveries. Each authenticated update is stored and published to open match boards immediately. ESPN provides the schedule, detailed player scorecards, and the score fallback. The Roanuz overlay applies only to mapped fixtures.

1. Put the Roanuz project API key in the server secret `ROANUZ_API_KEY`. Set `ROANUZ_MATCH_MAP` to a JSON object mapping each Roanuz match key to its Krikbuzz fixture ID, taken from the `match` parameter in the Krikbuzz match URL. Verify that both refer to the same fixture.
2. In the Roanuz console, set the webhook URL to `https://your-match-host/api/providers/roanuz/push`. The webhook authenticates the provider's `rs-api-key` header. Configure a public HTTPS host for this callback.
3. Subscribe the mapped fixtures to both Match and Ball-by-Ball Detail pushes in the Roanuz console or, with a project key and access token in your environment, run `node --env-file-if-exists=.env scripts/subscribe-roanuz.mjs`.
4. During a live fixture, compare provider timestamps, server receipt, and browser receipt. The server removes the polling wait after the push arrives. Time from a delivery on the field to a provider event depends on the provider, fixture, and coverage.

Use [Roanuz Match Push](https://www.cricketapi.com/v5/pages/match-webhook) and [Ball-by-Ball Detail Push](https://www.cricketapi.com/v5/pages/ball-by-ball-detail-push-webhook) for endpoint and plan access details.

## Score companions

| Platform | Build and run |
| --- | --- |
| Mac | Run `sh native/macos/build.sh`, then open `build/Krikbuzz Score.app`. The panel starts pinned. Use **Krikbuzz → Match server** for a remote endpoint. Click the pill to expand it, adjust opacity or style, drag to reposition it, or unpin it from the menu bar. |
| Android | Open [native/android](native/android) in Android Studio with JDK 17, Android SDK 35, and Gradle 8.11.1. Build and install the app. Supply the HTTPS match server URL, tap **Pin over apps**, and grant the overlay permission. The expanded card and ongoing notification both let you unpin it. Android can suppress overlays on protected screens. |
| iPhone | From [native/ios](native/ios), run `xcodegen generate` with Xcode and XcodeGen installed. Set signing and enable Push Notifications for the app target. Install on a device, enter the HTTPS match URL, then tap **Follow live score**. Configure APNs credentials on the server with a topic matching the signed app bundle ID. Use the sandbox endpoint for development profiles and production for distribution. The Lock Screen and Dynamic Island use Apple’s update cadence, prioritizing wickets and over ends. |
| Windows | On a Windows .NET 8 SDK machine run `dotnet run --project native/windows -- https://your-match-host`. The window is topmost, with expandable details, drag handle, theme and opacity controls. |

The Mac, Android, and Windows clients refresh real scores independently of the browser. On a live match page, **Pin score** opens the floating score immediately and requests an always-on-top window in supporting desktop browsers. On an HTTPS site on Android or iPhone the same action opens the installed companion for that fixture via its deep link. The web card is shown immediately.

## Verification

~~~sh
node --test test/*.test.mjs
node test/contract.mjs
node test/roanuz-contract.mjs
node test/hubs.mjs
~~~

The contract test starts a local service, connects 50 WebSocket clients, verifies every tested delivery in under one second, disconnects a client, checks replay, and exercises signup, roles, prediction scoring, chat, Ask, and the live simulator.

The two-hub test runs separate API processes against one SQLite database on the same machine. It verifies that a delivery committed on one hub reaches a socket on the second. To use Redis as a wake-up signal, set `REDIS_URL` and install the optional dependencies. Clients recover from missed signals using the committed event log. In a co-located production setup, set `SIMULATOR=0` and `AI_WORKER=0` on the secondary process. SQLite is for local development or one persistent host. The cloud deployment uses PostgreSQL for shared durable data.

## Walkthrough

- **Replay.** A socket starts with the last applied sequence. The hub captures the committed upper bound, sends stored balls, drains arrivals buffered during replay, then emits `ready`. Commentary, chat, and leaderboard updates do not advance the delivery cursor.
- **AI grounding.** The model selects from factual commentary choices or classifies a question. The server resolves the match data and computes every answer figure. The delivery transaction completes before any AI call.
- **100,000 fans.** Outbound bandwidth, sockets, and reconnect surges dominate. A 500-byte delivery to 100,000 fans every 2.5 seconds already requires about 20 MB/s in ball payloads. This repository’s 50-client test measures localhost delivery. A hosted benchmark and a shared-database deployment are separate verification steps.

For OTP, production environment, schema updates and the verification matrix, see [Production deployment](PRODUCTION.md).

Run `npm run build` to create the Cloudflare Pages bundle in `dist/`. The [deployment guide](PRODUCTION.md) covers Neon, Upstash, email and verification.

## Evaluation

- Public scoreboards, real fixture replay, scorecards, charts, XIs, share and mini-score are available without login.
- Create a fan account with your own email. Local development prints the verification code in the server console. Live inbox signup requires a configured email sender.
- The API accepts bearer tokens from login and OTP verification. `POST /api/auth/signup` starts the email challenge and returns HTTP 202. `POST /api/auth/verify-otp` completes signup and returns the account and token using the challenge cookie from the first request.
- Predictions, chat, and match Q&A are available to verified fans. Gemini is optional for match facts. Android and iOS builds pass CI. Overlay permissions and signed Live Activity delivery still need device verification.
- The required REST paths and `/ws?matchId=…&since=…` entry point are covered by the contract tests. The real-match default leaves the simulator disabled.

See [architecture and trade-offs](ARCHITECTURE.md) and the [deployment and test record](PRODUCTION.md).

### AI usage log

| Use | Verification |
| --- | --- |
| Codex assisted with UI, backend, tests and deployment configuration | Node unit and HTTP integration suites, Playwright and public GitHub CI |
| Optional Gemini selects commentary and match facts, and moderates chat | Server-generated facts bound the responses. Deterministic fallback and moderation behavior are tested |
