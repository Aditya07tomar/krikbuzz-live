# Krikbuzz Live architecture

```mermaid
flowchart LR
  Browser -->|HTTP, WSS and SSE| API[Node match service]
  Native[Native mini score and Live Activity] --> API
  API --> Providers[ESPN deliveries, Cricbuzz scores and optional Roanuz push]
  API --> DB[(PostgreSQL in cloud, SQLite locally)]
  API --> Redis[(Redis cache and rate limits)]
  API --> Model[Optional Gemini]
  API --> Mail[Resend, Brevo or SMTP]
```

## Data model

| Data | Storage and invariant |
| --- | --- |
| Fixtures and provider snapshots | Normalized fixtures and last good source snapshots keyed by match ID |
| Deliveries | `fan_balls` stores the provider delivery identity, ordered sequence, innings, over and normalized event |
| Predictions | `fan_predictions` has a unique user, match, innings and over key. The server locks picks and settles them in a transaction |
| Chat and reactions | Match-scoped messages with verified user identity, moderation and rate limits |
| Accounts | Argon2id password hashes, short-lived HMAC OTP challenges and hashed rotating refresh tokens |
| Replay | The client reconnects with its last sequence. The server sends stored missed balls in order, then drains queued live updates |
| Caches | Redis holds short-lived scores and distributed counters. PostgreSQL keeps durable records |

## Design trade-offs

- Provider polling sets the upstream freshness ceiling. Serialized ingestion and event-driven fan-out keep the delivery-to-client path separate. The 50-client test measures local fan-out after the delivery exists.
- The Cricbuzz board supplement verifies fixture teams and start time and rejects an older score. Predictions settle from the ESPN delivery log even when the supplemental result arrives first.
- Wides and no-balls use provider event IDs and do not advance legal overs. The score, crease stats and commentary share a sequenced snapshot.
- Gemini selects server-computed fact IDs. Missing model access uses deterministic cricket facts. No model output can introduce a new match statistic.
- At 100,000 fans, connections, backpressure and egress exhaust the single public hub first. The next iteration would separate a single ingestion worker from horizontally scaled hubs and use shared delivery events with replay backed by PostgreSQL.
- Render’s free service can sleep when idle. The public match board remains available when the transactional email transport is unconfigured.
