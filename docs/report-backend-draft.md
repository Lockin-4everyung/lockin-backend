# Backend Section Draft for Final Report (`GROUP_NAME_report.pdf`)

> Use this draft to populate the backend subsections of **Assignment 3 Final Report** (Sections 2.2, 2.4, 2.5, 2.6, 4.3, 4.4, and 5.2). Sections marked `[FILL AFTER USER TESTING]` should be completed once the ≥ 5 participant evaluation finishes.

---

## Section 2.2 — System Architecture and Backend Implementation

### Architectural Evolution from Assignments 1–2
In Assignments 1–2 (`19-Project-Architecture.md`), LockIn originally considered a managed Supabase backend (Supabase Auth + PostgreSQL + SQL RPC/RLS). During implementation, the team deliberately transitioned the backend to a **self-developed NestJS 11 REST API + Prisma 6 ORM** backed by **PostgreSQL 17 (hosted on Supabase)** for four practical engineering reasons:

1. **Full Control over Transactions, Locking, and Idempotency:** LockIn's core reliability guarantees—server-clock check-in classification, `Idempotency-Key` command deduplication (`pg_advisory_xact_lock`), optimistic locking (`version`), and row-level pessimistic locking (`SELECT ... FOR UPDATE`)—are significantly clearer, more testable, and easier to maintain in typed TypeScript services/repositories than in scattered PL/pgSQL RPCs.
2. **Unrestricted Transactional Email Delivery for External Users:** Supabase's default built-in SMTP restricts email delivery to project team members unless an external mail provider is wired up anyway. Owning the OTP and invitation flow in NestJS allowed us to implement a **Transactional Mail Outbox** with pluggable transports (`MailjetHttpMailTransport`, `SmtpMailTransport`, `FileCaptureMailTransport`, `DevLogMailTransport`).
3. **High Automated Testability:** NestJS + `@nestjs/testing` + Jest enabled fast unit and DI-wiring tests (**93.19% line coverage**) alongside real HTTP + PostgreSQL 17 E2E tests in GitHub Actions CI without relying on a live cloud project.
4. **Clear Backend Engineering Ownership (Section 3.3):** Building a structured modular backend directly demonstrates the group's backend architecture, API design, security hardening, and operational engineering.

### Actual System Architecture Diagram

```mermaid
flowchart TB
    User["Student (Android 13+ APK)"] -->|"HTTPS / JSON + Bearer JWT + Idempotency-Key"| API

    subgraph Render["Render Web Service (Singapore) — NestJS 11"]
        API["HTTP Pipeline: Helmet, Compression, CORS, Throttler, X-Request-Id, X-Server-Time, ETag"] --> Guard["Global AuthGuard (@Public opt-out)"]
        Guard --> Modules["Domain Modules: Auth, Users, Commitments, Schedule, Invitations, Participation, Health"]
        Modules --> Common["IdempotencyService, TokenCryptoService, AllExceptionsFilter"]
        Modules --> Outbox["Transactional MailOutboxService (FOR UPDATE SKIP LOCKED)"]
    end

    Modules -->|"Prisma 6 / Session Pooler (IPv4 :5432)"| DB[("Supabase PostgreSQL 17")]
    Outbox -->|"HTTPS :443 (Mailjet Send API v3.1)"| Mail["Mailjet → Student Inboxes (OTP & Invites)"]
    Common -->|"HTTPS :443 (Redacted URLs, 5xx & Traces)"| Sentry["Sentry (Error Monitoring & Tracing)"]
    Cron["Cron-job.org Keep-Alive (10m)"] -->|"GET /health/live"| API
```

### Key Technical Decisions & Rationale

| Decision | Implementation | Why It Fits LockIn |
| --- | --- | --- |
| **Modular Domain Architecture + Lightweight CQRS** | Separate NestJS modules (`Auth`, `Users`, `Commitments`, `Invitations`, `Participation`, `Mail`, `Health`); read queries separated into `ScheduleQueryService` with cursor pagination and `ETag`/`304 Not Modified` | Keeps code maintainable; reduces mobile polling bandwidth while remaining simple enough for a 4-person student team |
| **Passwordless Email OTP + Token Family Rotation** | 6-digit HMAC-SHA256 hashed OTP (max 5 attempts, 10-min TTL, advisory-locked rate limit) + short-lived JWT access token (15m) + opaque 30-day refresh token with reuse detection | Minimizes onboarding friction (no passwords or contact imports) while preventing stolen refresh-token replay |
| **Server-Authoritative Time & Concurrency** | Every check-in (`[start - 5m, end)`), on-time cutoff (`<= start + 5m`), and modify cutoff (`< start - 5m`) uses server time; `X-Server-Time` header syncs mobile countdowns; optimistic `version` + `FOR UPDATE` row locks prevent race conditions | Prevents client clock manipulation and conflicting concurrent edits/cancels/RSVPs |
| **Mobile-Safe Idempotency** | `Idempotency-Key` header + `pg_advisory_xact_lock` + `command_receipts` storing canonical SHA-256 payload hash | Safe retries over unstable mobile networks without creating duplicate commitments, RSVPs, or check-ins |
| **Transactional Mail Outbox + Strategy Pattern** | Emails are written inside the same DB transaction as OTP/commitment mutations, claimed with `FOR UPDATE SKIP LOCKED`, retried up to 5 times with exponential backoff, and sent via swappable `MailTransport` | Eliminates lost emails on transient failures and let us switch from SMTP to Mailjet HTTPS without changing any business logic |
| **Privacy & Access Boundaries** | Invite tokens stored hashed/encrypted, redacted as `[REDACTED]` in HTTP logs and Sentry; Pending/Declined/Outsider accounts cannot inspect group rosters or outcomes | Protects student privacy and matches the visibility rules defined in Assignment 1–2 |

---

## Section 2.4 — Significant Technical Challenge Encountered (Backend)

- **Render Free Tier Outbound SMTP Block:** During production smoke testing on Render Free, OTP emails enqueued in `mail_outbox` failed with `Connection timeout`. Root-cause investigation confirmed that Render blocks outbound SMTP ports (`25`, `465`, `587`) on free web services.
- **Resolution:** Because the mail subsystem used the **Strategy Pattern (`MailTransport`)** with a persistent `mail_outbox`, we added `MailjetHttpMailTransport` (`POST https://api.mailjet.com/v3.1/send` over HTTPS port `443`) using Node 22's built-in `fetch` with zero extra npm dependencies (PR #16). Once deployed, real OTP emails delivered to `@hcmut.edu.vn` within seconds.

---

## Section 2.5 — Testing, CI/CD, Deployment, and Known Limitations

### Deployment Summary
- **Backend URL:** `https://lockin-backend-mgme.onrender.com`
- **Health Endpoints:** `/health` (DB + server time), `/health/live` (liveness), `/health/ready` (readiness, returns `503` on DB outage or shutdown)
- **OpenAPI / Swagger Documentation:** `https://lockin-backend-mgme.onrender.com/api/docs`
- **Database:** PostgreSQL 17 on Supabase (Singapore region, connected via IPv4 Session Pooler `:5432`; Supabase public Data API disabled, RLS enabled on new tables)
- **Email Delivery:** Mailjet Transactional Send API v3.1 (HTTPS `:443`)
- **Monitoring:** Sentry (`@sentry/node`, Error Monitoring + Performance Tracing at 20% sample rate, sensitive URLs redacted) + structured JSON HTTP logs (`X-Request-Id`, latency in ms)
- **CI/CD Automation (`.github/workflows/ci.yml`):** Every PR and push to `main` runs Prettier format check, Prisma generate + TypeScript build, `prisma migrate deploy` on a PostgreSQL 17 container, Jest unit tests with enforced ≥ 70% coverage (current: **93.19% lines**, 47 tests), and HTTP E2E tests against PostgreSQL 17. Pushing passing code to `main` automatically triggers deployment via `RENDER_DEPLOY_HOOK_URL`.
- **Testing Evidence:** Detailed scenario matrix and results are documented in [`docs/testing-evidence.md`](./testing-evidence.md).

### Evaluation / Test Account Instructions for Lecturers (Section 3.6)
LockIn uses passwordless **Email OTP** authentication, so no pre-provisioned password is needed:
1. Open the installed Android APK (or call `POST /api/v1/auth/otp/request` via Swagger UI).
2. Enter any valid personal/university email address → receive a 6-digit verification code via email (typically within 5–15 seconds; check Spam if delayed).
3. Enter the 6-digit code to sign in automatically (new accounts are created on first verified OTP).
4. To evaluate the full two-person study-commitment flow (Create → Invite → RSVP → Check-in → Outcome), use two separate email addresses on two devices (or one device + Swagger UI).

### Known Limitations (Current Release)
1. **Free-Tier Hosting & Cold Starts:** Render Free instances sleep after 15 minutes of inactivity (~30–50s cold start). We mitigate this during evaluation using an external 10-minute `GET /health/live` keep-alive monitor (`cron-job.org`), though occasional platform restarts can still introduce initial latency.
2. **No Automated TTL Cleanup Job Yet:** Expired rows in `otp_challenges`, revoked `refresh_tokens`, old `command_receipts`, and sent `mail_outbox` records are not yet pruned by a scheduled background job (tracked as a future maintenance issue).
3. **No Server-Side Remote Push Notifications:** Reminders rely on local device notifications (`expo-notifications`) and email invitations rather than FCM/APNs remote push; cancelled sessions synchronize when the app refreshes or returns to foreground.
4. **Mailjet Free Quota:** Limited to 200 emails/day (6,000/month), which is sufficient for pilot testing and evaluation but would require a paid plan or verified custom domain for campus-wide scale.

---

## Section 2.6 & 4.3–4.4 — Monitoring, Usage Metrics, and Post-Evaluation Improvement

### Selected Backend Metrics & Rationale
- **Technical Reliability & Performance (Sentry + Render JSON Logs + `mail_outbox`):**
  - *Unhandled 5xx error count & error rate* (Sentry Error Monitoring)
  - *API response latency (p50 / p95)* (Sentry Tracing + `RequestContextInterceptor` logs)
  - *Email delivery success rate & average send latency* (`mail_outbox` SQL Query #6 in [`docs/usage-metrics-queries.sql`](./usage-metrics-queries.sql))
- **User Interaction (Anonymized PostgreSQL Aggregates via `docs/usage-metrics-queries.sql`):**
  - *Total external participants & commitments created/cancelled/rescheduled* (Query #1)
  - *Invitation RSVP rate, accept rate & median invite-to-RSVP time* (Query #2)
  - *Check-in attendance rate (`on_time` vs. `late` vs. `not_confirmed`)* (Query #3)
  - *Self-reported outcome rate (`completed` vs. `left_early` vs. `unconfirmed`)* (Query #4)
  - *Returning user rate (≥ 2 accepted sessions)* (Query #5)

### Collected Results `[FILL AFTER USER TESTING]`
- **Evaluation Period:** `[YYYY-MM-DD to YYYY-MM-DD]`, **External Participants:** `[N >= 5]`
- **Reliability Findings (Sentry & Logs):** `[Insert 5xx count, p50/p95 API latency, mail delivery success rate %]`
- **User Interaction Findings (SQL Aggregates):** `[Insert RSVP %, On-time Check-in %, Outcome report %, Returning users %]`
- **Interpretation & Limitations:** `[Explain why drop-offs/delays occurred and acknowledge small sample size / short pilot window]`
- **Implemented Improvement (`v1.0.1`):** `[Link GitHub Issue + PR + verification result for the improvement made after user testing]`

---

## Section 5.2 — Backend AI Usage and Contribution Statement

> Mirrors [`AI_ASSISTANCE.md`](../AI_ASSISTANCE.md) in the `lockin-backend` repository.

| Component | AI Tool and Level | AI Contribution | Student Contribution and Verification | Responsible Member |
| --- | --- | --- | --- | --- |
| Backend architecture & DB schema | Gemini (Antigravity) - L1 | Suggested relational modeling options and trade-offs vs. Supabase RPC | Decided migration to NestJS 11 + Prisma 6 + PostgreSQL 17; verified migrations and schema constraints | Minh Phan |
| Core API modules (Auth, Commitments, Schedule, Invitations, Participation, Mail) | Gemini (Antigravity) - L2 | Drafted initial NestJS modules, repositories, transactional outbox, Mailjet HTTPS transport, and security hardening | Aligned all business/visibility/time rules with Assignments 1–2, reviewed PR #1–#16, verified via unit & E2E tests | Minh Phan |
| Automated testing & CI/CD + Sentry | Gemini (Antigravity) - L2 | Generated unit test scaffolds, GitHub Actions workflow, Sentry redaction helper, and Dockerfile | Enforced ≥ 70% Jest coverage gate (achieved 93.19% lines), verified CI runs against PostgreSQL 17 | Minh Phan |
| Technical documentation (`README.md`, `AI_ASSISTANCE.md`, test evidence) | Gemini (Antigravity) - L1 | Assisted with structuring and clarity | Verified accuracy against actual commands, env vars, and test results | Minh Phan |
| Cloud deployment, secrets & production verification | None - L0 | None | Independently provisioned Supabase, Mailjet, Sentry, Render, cron keep-alive, and ran production smoke tests | Minh Phan |
