# Krikbuzz Live

A live India–Australia T10 match centre. Watch the demo, catch up on missed deliveries, predict the next over, chat, and ask questions grounded in the scorecard.

## Local match

Node.js 24 is sufficient for the core service. Start it with:

~~~sh
node --env-file-if-exists=.env server.mjs
~~~

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The demo delivers a ball every 2.5 seconds and cycles through fixtures. The SQLite file lives at `data/krikbuzz.sqlite`. Set `DB_PATH` to use a separate file. Docker Compose is another local option with `docker compose up --build`.

Copy [.env.example](.env.example) to `.env` to configure credentials. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before starting to seed an admin account. Signups are always fans. Set `GEMINI_API_KEY` for Gemini commentary selection, moderation, question intent, and innings highlights. The app can run locally with deterministic commentary, a word filter, and common scorecard questions when no key is configured.

For background wicket alerts in supported browsers, run `npm install`, generate VAPID keys with `npx web-push generate-vapid-keys`, and set the three `VAPID_*` variables. Sign in and enable **Wicket alerts** from the account menu. Without VAPID, local browser notifications require the match to remain open in a background tab. On a public deployment use HTTPS, set `COOKIE_SECURE=1`, and mount a persistent volume. The reverse proxy must forward WebSocket upgrades.

## Score companions

| Platform | Build and run |
| --- | --- |
| Mac | Run `sh native/macos/build.sh`, then open `build/Krikbuzz Score.app`. The panel starts pinned. Use **Krikbuzz → Match server** for a remote endpoint. Click the pill to expand it, adjust opacity or style, drag to reposition it, or unpin it from the menu bar. |
| Android | Open [native/android](native/android) in Android Studio with JDK 17, Android SDK 35, and Gradle 8.11.1. Build and install the app. Supply the HTTPS match server URL, tap **Pin over apps**, and grant the overlay permission. The expanded card and ongoing notification both let you unpin it. Android can suppress overlays on protected screens. |
| iPhone | From [native/ios](native/ios), run `xcodegen generate` with Xcode and XcodeGen installed. Set signing and enable Push Notifications for the app target. Install on a device, enter the HTTPS match URL, then tap **Follow live score**. Configure APNs credentials on the server with a topic matching the signed app bundle ID. Use the sandbox endpoint for development profiles and production for distribution. The Lock Screen and Dynamic Island use Apple’s update cadence, prioritizing wickets and over ends. |
| Windows | On a Windows .NET 8 SDK machine run `dotnet run --project native/windows -- https://your-match-host`. The window is topmost, with expandable details, drag handle, theme and opacity controls. |

The Mac, Android, and Windows clients use the same snapshot and WebSocket as the website, and stay active independently of the browser. In the website, **Pin score** toggles the in-page card. Its expanded view offers **Pop out** in browsers with Document Picture-in-Picture, with a regular compact browser-window fallback.

## Verification

~~~sh
node --test test/cricket.test.mjs
node test/contract.mjs
node test/hubs.mjs
~~~

The contract test starts a local service, connects 50 WebSocket clients, verifies every tested delivery in under one second, disconnects a client, checks replay, and exercises signup, roles, prediction scoring, chat, Ask, and the live simulator.

The two-hub test runs separate API processes against one SQLite database on the same machine. It verifies that a delivery committed on one hub reaches a socket on the second. To use Redis as a wake-up signal, set `REDIS_URL` and install the optional dependencies. Clients recover from missed signals using the committed event log. In a co-located production setup, set `SIMULATOR=0` and `AI_WORKER=0` on the secondary process. The current SQLite deployment is for one host. Independent hosts need shared server-side storage such as the PostgreSQL design in [BUILD_PLAN.md](BUILD_PLAN.md).

## Walkthrough

- **Replay.** A socket starts with the last applied sequence. The hub captures the committed upper bound, sends stored balls, drains arrivals buffered during replay, then emits `ready`. Commentary, chat, and leaderboard updates do not advance the delivery cursor.
- **AI grounding.** The model selects from factual commentary choices or classifies a question. The server resolves the match data and computes every answer figure. The delivery transaction completes before any AI call.
- **100,000 fans.** Outbound bandwidth, sockets, and reconnect surges dominate. A 500-byte delivery to 100,000 fans every 2.5 seconds already requires about 20 MB/s in ball payloads. This repository’s 50-client test measures localhost delivery. A hosted benchmark and a shared-database deployment are separate verification steps.
