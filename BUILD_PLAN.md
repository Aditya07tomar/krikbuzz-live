# Krikbuzz Live

## Product

Open the app and the match is already in progress. The score, current over, and latest delivery are immediately visible. Anyone can watch, read chat, view the leaderboard, and ask a question. Fans sign in to predict, post in chat, or opt into wicket alerts. The same URL always leads to the current edition of the demo match.

### Match screen

| Surface | What the fan sees |
| --- | --- |
| Header | Krikbuzz Live wordmark, live connection indicator, sign-in or account menu |
| Score | Batting side, runs and wickets, overs, current run rate, opponent's score, and chase target when applicable |
| Floating score | An optional live score pill that expands into a compact match card while the fan stays on the current screen |
| This over | Compact ball chips for runs, dots, wickets, and extras, with accessible labels |
| Ball-by-ball | Newest delivery first, over position, event, and one line of commentary. If the fan scrolls back, a new-balls button brings them to the latest delivery |
| Predict | The exact upcoming over, three bucket buttons, pick confirmation, and settled points once the over ends |
| Leaderboard | Rank, fan name and points, with the signed-in fan's rank visible even when outside the top rows |
| Chat | A live message list, a short composer, and actionable feedback for rate limits or rejected messages |
| Ask | A question field, optional voice input, answer, and the delivery through which the answer was calculated |
| Scorecard | Batting and bowling figures by innings, extras, and three highlights when an innings ends |

On mobile, keep the score and current over at the top and use a single tab row for **Feed**, **Scorecard**, **Predict**, and **Chat**. The leaderboard lives in Predict. Ask opens a sheet from a labeled action in the header and remembers its conversation for the current fixture. On desktop, give the feed the left column and put Predict, Chat, and Ask in a right-hand panel. Auth opens over the match and returns fans to their previous action.

Use a charcoal palette, off-white text, a restrained lime accent for live state and selection, and muted coral for wickets. Use a dense sans-serif for labels and tabular numerals for scores and statistics. Let score size and alignment establish hierarchy. Every badge and label earns its space by showing a real state or helping the fan act. Skip promotional copy and decorative panels. Motion is limited to a brief new-ball highlight and respects reduced-motion settings.

Build at 360 px first, then verify tablet and desktop layouts. Include keyboard navigation, visible focus, accessible tab and dialog behavior, and restrained live-region announcements for wickets, reconnects, and confirmation. Use a score-shaped loading skeleton, a reconnect indicator while replay is in progress, and an offline timestamp when showing a cached scorecard. Chat and Ask errors appear beside the input so fans can keep following the match.

### Floating score

**Compact.** A pin control on the scoreboard opens a corner pill with the batting team, score, overs, and connection status. For example, `IND 92/2 · 8.4 ov`. In-page pinning keeps it visible while scrolling or switching match tabs. **Pin over apps** opens the installed companion where supported. The companion keeps the pill above other apps while the fan works, browses, or messages, even after they close the Krikbuzz browser tab.

**Expanded.** Tap or click the pill to open a card in place. Start with the score, run rate, and chase equation when applicable, then show the current batters, bowler, recent deliveries, and a link to the full scorecard. Keep the live score in the same position during expansion. On narrow phones, the card expands above the bottom navigation and scrolls internally if needed. Keep the compact pill clear of the chat composer and collapse the card before opening the keyboard or a blocking dialog.

**Appearance.** Put controls behind a settings button inside the card. Offer Solid, Glass, and High Contrast presets, a live-preview background opacity slider, two sizes, a corner selector, and optional drag-to-snap within the page. Apply opacity to the panel background and keep the score and controls legible. Remember the user's appearance, position, and pin state locally, including for signed-out fans. Provide a reset button, keyboard controls, visible focus, and reduced-motion behavior.

### Score over other apps

| Platform | Cross-app experience |
| --- | --- |
| Mac | A menu-bar companion opens an always-on-top AppKit panel. Click the pill to expand it, move it between displays, and restore it from the menu bar. Configure it to follow Spaces and join eligible full-screen apps. [Apple AppKit window behavior](https://developer.apple.com/documentation/appkit/nswindow/collectionbehavior-swift.struct) |
| Windows | A system-tray companion uses a topmost desktop window. The collapsed score stays visible when another regular window has focus, and its controls and appearance match the Mac panel. [Microsoft topmost window API](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowpos) |
| Android | A native companion asks for Android's **Display over other apps** permission on the first pin. The user can tap the pill to expand it, drag it to an edge, and unpin it from the pill or its ongoing notification. Android controls visibility on system screens and lets apps suppress overlays. [Android overlay windows](https://developer.android.com/reference/android/view/WindowManager.LayoutParams#TYPE_APPLICATION_OVERLAY) · [Android protected screens](https://developer.android.com/security/fraud-prevention/activities) |
| iPhone | A native companion offers a Live Activity on the Lock Screen and Dynamic Island on supported models. The fan can touch and hold the Island for the expanded score and chase details. iOS controls placement, appearance, update cadence, and when the activity appears. Opacity and custom placement are available in the in-app card. [Apple Live Activities](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities) · [Dynamic Island gestures](https://support.apple.com/en-gb/guide/iphone/iph28f50d10d/26/ios/26) |
| Web | Keep the in-page pill on all supported browsers. On compatible desktop browsers, offer **Pop out** for an always-on-top Picture-in-Picture card tied to the match tab. The browser manages placement. [MDN Document Picture-in-Picture](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API) |

The native Android, Mac, and Windows companions use the same public match snapshot, delivery schema, and WebSocket resume protocol as the website. They keep a connection only while the score is pinned, cache the last public score locally, and reconnect from the last applied sequence after a network change or device sleep. Mac and Windows keep the collapsed score from taking keyboard focus when a ball arrives. Android runs the overlay from a user-started foreground service while pinned, with an explicit stop action and the applicable service declaration for distribution. The underlying app still receives input outside the pill or card. [Android foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types)

On iPhone, send ActivityKit updates from committed match data via APNs. Prioritize wickets, over ends, and innings changes, and coalesce routine balls within the system's update budget. Include a freshness timestamp and link to the live match. End the activity at the fixture result and give the fan a one-tap way to follow the next demo fixture. [ActivityKit push updates](https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications)

During a gap, show the last known score with reconnecting or offline status. Continuous score clients catch up by sequence, show the newest score immediately after replay, and keep the fan's expanded or collapsed choice across innings and fixture changes.

### Features for following the match

- **Catch me up.** On return, show a short recap from the last full match view, with wickets, the score change, and any innings break or result. Build the recap from committed deliveries and link to the first missed ball. Keep the eyes-on-match marker separate from the transport cursor, so balls received in a background tab still count as missed.
- **Wicket glance.** Briefly show who went out on the compact pill, then return to the usual score. Highlight only a newly received live wicket once, with no automatic expansion. Fans can turn the highlight off in widget settings.
- **Pin a player.** Tap a batter or bowler to put their live figures in the expanded card and leave them there while reading chat or using the desktop pop-out. The pin follows the player within the fixture and clears when the next fixture starts.

## Stack and deployment

- **Web** uses React, TypeScript, and Vite. Serve the built app, API, and WebSocket on the same origin.
- **API and WebSocket** use Node.js, Express, and `ws`. Shared TypeScript schemas define HTTP inputs, ball payloads, and socket events.
- **PostgreSQL** stores users, sessions, matches, innings, deliveries, scorecards, predictions, points, chat, and background work. Migrations and a demo seed are included.
- **Redis** carries match-change signals when two or more API instances are running. Each hub retrieves committed changes in order and shares them across its sockets. A single-instance local setup can run without Redis.
- **AI worker** uses Gemini as the hosted default, with the model name set in deployment configuration. Persisted jobs handle commentary and summaries. Chat moderation and question interpretation have explicit time budgets and separate concurrency from commentary.
- **Delivery** includes a hosted HTTPS demo, local Docker Compose startup, environment examples, CI, migrations, and deployment instructions. Use an always-on service for the simulator. Keep secrets in the deployment environment and seed the admin from protected configuration.

## Data and match engine

The public match ID stays `demo`. Each simulated fixture has two T10 innings and a fixture number. The public integer `innings` IDs and `seq` increase across fixture boundaries, so an old reconnect cursor or prediction can never refer to the wrong fixture. The UI displays the familiar innings and over labels separately. Leaderboards are fixture-scoped, with the finished fixture's result retained.

The simulator schedules a delivery every 2.5 seconds. It generates from a seeded random source so tests can recreate fixtures, and it saves the next due time with the match state. Multiple scheduler instances may check the same match. A PostgreSQL row lock and the due-time check give one instance the right to commit each scheduled delivery. On a restart the next due delivery resumes from stored state. A completed innings or fixture advances within the same loop. The next scheduled tick can bowl the next delivery without a ceremonial pause.

| Stored data | Invariant |
| --- | --- |
| Users and sessions | Normalized email is unique. Passwords are hashed using an established Argon2id library. Session tokens are opaque, expire, and are stored as digests. The server reads the account role |
| Match and innings | Each delivery is applied to the current innings and its legal ball count under the match lock. The resulting score state is persisted |
| Deliveries | Unique `(match_id, seq)`. Store batter, bowler, batting runs, extras, legality, wicket when applicable, and the resulting score snapshot |
| Overs and predictions | One pick per `(user_id, match_id, innings, over)`. The first delivery of an over locks it, including a wide or no-ball |
| Points | Each settled prediction has one points record. Retries cannot add points twice |
| Chat | Each approved message has a stable ID and server timestamp and is persisted before broadcast |
| Background jobs and match changes | Created in the same transaction as their source event. Stable keys prevent duplicate jobs or duplicate application of completed work |

Wides and no-balls add runs without advancing the legal count. Render overs from the quotient and remainder of legal balls divided by six, and calculate run rate as runs times six divided by legal balls. At zero legal balls, show a dash for run rate. Track batter and bowler figures, strike changes, wickets, extras, chase completion, and T10 limits in the same engine. Generate only events the engine supports. A deterministic test fixture exercises extras, wickets, innings changes, and the final ball of a chase.

## HTTP and WebSocket contract

| Route | Behavior |
| --- | --- |
| `GET /api/health` | Returns `{"status":"ok"}`. An independent readiness check covers service dependencies |
| `POST /api/auth/signup` | Accepts `email`, `password`, and `name`. Returns `{token,user}` and assigns the fan role on the server |
| `POST /api/auth/login` | Accepts `email` and `password`. Returns `{token,user}` |
| `GET /api/matches` | Lists the active demo and its current score state |
| `GET /api/matches/:id/balls?since=<seq>` | Returns `{balls:[...]}` with all committed deliveries after the supplied sequence, in ascending order, through a high-water mark captured for that response |
| `/ws?matchId=<id>&since=<seq>` | Replays missed balls in order, then continues live. Each delivery has top-level `type: "ball"` and integer `seq` |
| `POST /api/matches/:id/predictions` | Takes `innings`, `over`, and `bucket`. Requires bearer auth. Returns HTTP 409 for a locked window or duplicate pick |
| `GET /api/matches/:id/leaderboard` | Returns ranked fixture totals with deterministic tie ordering |
| `POST /api/matches/:id/chat` | Takes `text` and requires bearer auth. Returns HTTP 422 for abuse and 429 for throttling |
| `POST /api/matches/:id/ask` | Takes `question` and always returns an `answer` string for valid questions, including when the available data cannot answer |
| `POST /api/matches/:id/simulate` | Requires an admin role. An authorized call advances one delivery through the same engine as the scheduler |

Auxiliary endpoints provide a consistent match snapshot, recent chat, the current fan's picks, and browser session restoration. The snapshot includes the sequence through which its score and recent feed are complete, plus the currently eligible prediction targets with the exact `innings` IDs and one-based `over` numbers. Use bearer authorization for API clients. For the browser, restore an in-memory API credential via an expiring, Secure, HttpOnly same-origin session cookie. Rate-limit authentication and validate request sizes and schemas server-side. Return 401 for missing authentication, 403 for a signed-in fan attempting admin simulation, and 404 for unknown match IDs.

## Realtime and recovery

1. The engine commits the delivery, resulting score, prediction changes, and durable match event together. The local hub wakes immediately after commit. Other hubs wake via Redis. A periodic read of the durable change stream recovers missed signals and dispatcher interruptions.
2. Each hub advances one ordered cursor per match and serializes each event for its local subscribers. A socket has a bounded send buffer. A slow socket is closed and resumes from its last applied delivery.
3. On connection, the hub registers the socket to buffer new deliveries and captures the committed high-water sequence. It sends the database rows after `since` through that sequence in ascending order. Rows arriving during replay are held until the replay finishes, then sorted, deduplicated, and released before the live stream continues.
4. A fresh browser loads the snapshot and connects using its sequence. During a reconnect, it keeps the last visible score and resumes from the last ball it applied. It ignores duplicates and restarts recovery if it detects a gap. On a full reload it takes a fresh snapshot.
5. Commentary, chat, leaderboard, and innings summaries have distinct event types. They never advance the ball cursor. After reconnect the browser refreshes ancillary state and merges live events by stable ID or revision, including commentary that arrived while it was offline.

Keep AI, push delivery, and socket writes outside the delivery transaction. Use heartbeat and jittered reconnect backoff. Index replay by match and sequence and read large replays in database batches. A catch-up remains ordered even when new balls arrive throughout it.

## Predictions and fan chat

**Predictions.** Open a window for the following over during the current one, so a fan usually has roughly a full over to choose. Make the next innings' opening over available from the preceding innings, including across fixture resets. Keep it in the expanded Predict view until a transition looks close, then bring it into the main panel. This gives fans a chance to pick even when a chase or innings ends early. Label the innings and fixture on that pick. A prediction write takes the same match lock as the first delivery and checks the over state inside that transaction.

Award 10 points for the correct bucket, 3 when the pick differs by one bucket, and 0 otherwise. Settle when the sixth legal ball is played, using all runs in the over including extras. If an innings ends during a partial over, void that over's picks and any windows the match skipped. Broadcast the settlement after commit and update the leaderboard. Show whether a pick is open, accepted, locked, scored, or voided.

**Chat.** Enforce a rolling, shared limit of five valid send attempts per fan per match in ten seconds. Apply it before calling moderation and include a retry time in 429 responses. Use a small local filter for clear abuse and a structured AI moderation verdict for remaining messages. Rejected text returns 422 and is never shown to other fans. If moderation is temporarily unavailable, return a retryable 503. Persist and fan out only accepted messages. Render text as text and keep the fan's draft when a send fails.

## AI

| Feature | Generation and grounding |
| --- | --- |
| Ball commentary | A worker reads only the committed delivery. It asks the model for a structured commentary choice restricted to phrases applicable to that outcome. The renderer inserts player names and figures from the delivery. The feed displays a factual line immediately and applies the AI line as a patch when ready. Failed jobs retry with backoff, independently of play |
| Ask the match | The model maps a question to a supported intent and typed parameters. The server resolves the team, player, and innings against stored data, runs a fixed query or calculation as of a single ball sequence, then renders the answer from that result. Ambiguous questions get a clarification and unsupported questions get a refusal. Model output never supplies score figures or executes a query |
| Innings highlights | At innings completion, calculate candidate facts such as top scorer, best bowling figures, and highest-scoring over. The AI selects three grounded highlights and fixed rendering inserts the figures. Deliver the summary asynchronously to the scorecard |

Initial Ask intents cover the current score, top scorer, leading wicket-taker, a player's batting or bowling figures, recent boundaries or wickets, the highest-scoring over, current run rate, and runs and balls needed in a chase. Handle ties explicitly. Bound supported parameters to the current fixture and treat user text as input data. Test ambiguous names, unsupported trivia, future outcomes, and attempts to override the grounding rules. CI uses a fake provider. The hosted demo uses a configured model and gets an end-to-end provider smoke test.

## Bonuses

- **Wicket notifications.** A service worker receives opt-in web push. Send from the committed wicket event and deduplicate by subscription and ball sequence. Fans control alerts from the match screen or account menu.
- **Offline scorecard.** Cache the app shell and last successfully loaded public scorecard. Show its last-updated time when offline. Reconnect and refresh on return. Keep authenticated responses and writes out of the service-worker cache.
- **Voice Ask.** Show a mic button in browsers that support dictation. Put the transcript in the existing question field so the fan can correct it before sending. The answer goes through the same grounded endpoint.

## Build order and exit checks

| Milestone | Deliverable and evidence |
| --- | --- |
| 1. Foundation | Repo structure, migrations, demo seed, HTTP contracts, auth, and roles. Contract tests cover signup, login, health, and access to simulation |
| 2. Core live match | Engine, scheduler, REST replay, WebSocket resume, scoreboard, ball feed, and scorecard. Tests prove legal-ball arithmetic, fixture rollover, catch-up ordering, and conformance under a live burst |
| 3. Match interactions | Predictions, leaderboard, and chat. Tests cover simultaneous prediction and first-ball writes, duplicate picks, every scoring case, shared chat throttling, moderation, and fan-out |
| 4. AI | Commentary, Ask, and innings highlights backed by typed data. Tests exercise invalid model output, provider delays, retries, refusal, and numerical accuracy against stored fixtures |
| 5. Web widget and polish | Ship the in-page widget, browser pop-out, catch-up recap, wicket glance, and player pin. Verify phone and desktop layouts, keyboard flows, loading and reconnect states, and the complete fan journey in a real browser. Exercise offline scorecard, push, and voice on supported clients |
| 6. Cross-app score | Build and test the native Mac, Windows, and Android overlays and iPhone Live Activity against the same hosted match. Document install, pin, and unpin for each platform |
| 7. Live handoff | Deploy two hubs with Redis and an always-on simulator. Run the contract and load smoke tests against the hosted URL. Provide signed test builds through the applicable platform channels, with setup instructions, API examples, a brief walkthrough, and actual test results |

Keep commits organized by milestone. One load harness connects 50 WebSocket clients to the hosted service, measures commit-to-receipt latency with synchronized timestamps, and reports maximum and percentile latency. Its pass condition is every observed delivery reaching every connected client in under one second with no missing sequences. A replay test disconnects a subset, lets several balls pass, then reconnects during play and compares their sequences to the stored deliveries. A separate two-instance run verifies cross-hub delivery and recovery after a Redis interruption. The hosted smoke test also records the longest gap between committed demo deliveries, including innings and fixture transitions.

For the floating score, verify expand and collapse with touch, mouse, and keyboard. On Mac and Windows, pin it, close the browser, switch between regular apps, and confirm the score still advances. Exercise multiple displays, focus and eligible full-screen behavior. On Android, verify the permission flow, switching apps, protected screens, rotation, reconnecting after sleep, and stopping the overlay from its notification. On a supported iPhone, verify Dynamic Island expansion, background push updates, the Lock Screen score, and fixture completion. During reconnect and fixture rollover, compare the continuous widget's score and sequence to the main scorecard, confirm its presentation stays open or collapsed as selected, and check that replayed wickets produce no live highlights. Exercise the catch-up recap across an innings break.

## Walkthrough

**How does a fan catch up?** The fan sends the last ball they applied. The server captures a committed upper bound and replays from the database while buffering arrivals. It then releases buffered balls in sequence and keeps the same socket live.

**How do you stop the AI inventing stats?** The model can select an intent or wording. The server owns the cricket facts and every figure in the answer. An answer is tied to the stored deliveries through a particular sequence.

**What breaks first at 100,000 fans?** Socket capacity, outbound bandwidth, reconnect surges, and chat volume need attention first. For example, 100,000 fans receiving a 500-byte delivery every 2.5 seconds consume about 20 MB/s in ball payloads alone, before transport overhead and other events. Add WebSocket capacity horizontally, serialize once per event per instance, reuse one durable stream reader per match per instance, and bound client queues. Serve large replay bursts in indexed batches and monitor commit-to-send latency, socket counts, replay volume, AI queue age, and the simulator's maximum delivery gap. The 50-client hosted test validates the submission target. Larger capacity needs a separately measured load test.
