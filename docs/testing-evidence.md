# Backend Testing Strategy & Evidence (`lockin-backend`)

This document provides verifiable testing evidence for **Assignment 3 — Section 2.5 (Testing and Deployment)**, **Section 3.5 (Testing and Quality Assurance)**, and **Section 7 (Submission Requirements — Testing Evidence)**.

- **Repository:** `https://github.com/Lockin-4everyung/lockin-backend`
- **Production Base URL:** `https://lockin-backend-mgme.onrender.com`
- **Swagger / OpenAPI Docs:** `https://lockin-backend-mgme.onrender.com/api/docs`
- **CI/CD Workflow:** [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)

---

## 1. Testing Strategy

Backend verification is organized into three layers:

| Layer | Runner & Tooling | Scope | Database / External Services |
| --- | --- | --- | --- |
| **1. Unit & Module Wiring Tests** | Jest (`npm run test:cov`), `@nestjs/testing`, `ts-jest` | Domain time boundaries, env validation, DTO transforms, auth/OTP & refresh rotation, commitments/schedule CQRS, invitations/participation rules, idempotency, ETag/304, exception filter, Sentry redaction, Mail Outbox & Mailjet/SMTP transports, NestJS DI container wiring | Mocked Prisma & transports (runs in ~5s, no DB required; **≥ 70% global coverage threshold enforced**) |
| **2. HTTP End-to-End (E2E) Tests** | Node test runner (`npm run test:e2e`) over real HTTP server (`PORT=0`) | Full HTTP request/response flows across real NestJS pipeline (Helmet, ValidationPipe, ThrottlerGuard, AuthGuard, ETag, AllExceptionsFilter) against PostgreSQL 17 | Real **PostgreSQL 17** (`prisma migrate deploy`) + local `FileCaptureMailTransport` (no live SMTP) |
| **3. Production Smoke & Integration Tests** | Manual `curl` + Swagger UI + Render/Supabase/Mailjet/Sentry verification | Live HTTPS deployment, health probes, real email OTP delivery to external inboxes, JWT issuance, rate limiting, and real Android APK end-to-end flows | Live Render (Singapore), Supabase PostgreSQL, Mailjet HTTPS API v3.1, Sentry |

Every Pull Request and push to `main` runs the automated CI pipeline in `.github/workflows/ci.yml`:
1. `npm run format:check` (Prettier)
2. `npm run build` (`prisma generate && tsc`)
3. `npm run prisma:deploy` (against `postgres:17-alpine` service container)
4. `npm run test:cov` (publishes coverage summary + uploads `jest-coverage-report` artifact)
5. `npm run test:e2e`
6. On `main` push: triggers `RENDER_DEPLOY_HOOK_URL` only after all tests pass.

---

## 2. Automated Test Coverage Summary

Latest verified Jest coverage run (`npm run test:cov` — **6/6 suites, 47/47 unit tests passed**):

| Metric | Covered / Total | Coverage | Enforced Threshold | Status |
| --- | ---: | ---: | ---: | --- |
| **Statements** | 1178 / 1262 | **93.34%** | ≥ 70% | PASS |
| **Branches** | 527 / 667 | **79.01%** | ≥ 70% | PASS |
| **Functions** | 228 / 249 | **91.56%** | ≥ 70% | PASS |
| **Lines** | 1109 / 1190 | **93.19%** | ≥ 70% | PASS |

### Per-Module Line Coverage Highlights
- `src/config/*` (fail-fast env validation): **100%**
- `src/common/*` (error codes, idempotency, time boundaries, token crypto, URL redaction, Sentry): **100%**
- `src/health/*` (liveness, readiness, 503 DB outage & shutdown): **100%**
- `src/auth/*` (OTP, JWT guard, refresh token rotation & reuse detection): **98.64%**
- `src/users/*`: **96.66%**
- `src/participation/*` (check-in window & self-report outcomes): **96.61%**
- `src/mail/transports/*` (Mailjet HTTPS, SMTP, FileCapture, DevLog, Composite): **98.00%**
- `src/commitments/*` (CRUD, repository, mapper, cursor schedule): **90.90%**
- `src/invitations/*` (pending inbox, token preview/respond, resend cooldown): **87.62%**

---

## 3. Tested Scenarios Matrix (Expected vs. Actual Results)

| ID | Category | Test Scenario | Test Layer / File | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- | --- | --- |
| **TC-01** | Auth / OTP | Request OTP with valid email & verify 6-digit code | Unit + E2E (`test/auth.e2e.cjs`, `auth-and-users.spec.ts`) | OTP hashed with HMAC-SHA256, email enqueued in `mail_outbox`, valid code returns `accessToken` + `refreshToken` + `user` | Passed; generic response message prevents account enumeration | PASS |
| **TC-02** | Auth / OTP | Invalid OTP, expired OTP, > 5 wrong attempts, and per-email OTP rate limit | Unit + E2E (`test/auth.e2e.cjs`, `auth-and-users.spec.ts`) | Returns `401 INVALID_OTP` on wrong/expired/max-attempts; `429 OTP_RATE_LIMITED` beyond 5 requests / 15 min | Passed; transaction lock prevents concurrent OTP race conditions | PASS |
| **TC-03** | Auth / Tokens | Refresh token rotation & Token Family reuse detection | Unit + E2E (`test/auth.e2e.cjs`, `auth-and-users.spec.ts`) | Refreshing rotates token and revokes old token; replaying a revoked token revokes entire token family (`401 AUTH_REQUIRED`) | Passed; verified row-level `FOR UPDATE` locking | PASS |
| **TC-04** | Auth / Guard | Access protected route without JWT, with deleted user, or after logout | Unit + E2E (`auth-and-users.spec.ts`, `test/auth.e2e.cjs`) | Returns `401 AUTH_REQUIRED` with `WWW-Authenticate: Bearer` header; DB-verified user lookup | Passed | PASS |
| **TC-05** | Commitments | Create commitment with 1–3 invitees, future UTC times, valid IANA timezone; reject self-invite/duplicates/invalid range | Unit + E2E (`commitments-and-schedule.spec.ts`, `test/api.e2e.cjs`) | Returns `201 Created`, creator gets `accepted` membership (not auto-checked-in), invitees get `pending` invitations + shared invite link | Passed | PASS |
| **TC-06** | Commitments | Update commitment with optimistic lock (`version`), reschedule, add/remove invitees before `start - 5m` cutoff | Unit + E2E (`commitments-and-schedule.spec.ts`, `test/api.e2e.cjs`) | Stale `version` returns `409 VERSION_CONFLICT`; edits at/after `start - 5m` rejected; removed invitee loses link access; schedule change notifies members | Passed | PASS |
| **TC-07** | Commitments | Cancel commitment (creator before `start - 5m`) & withdraw after schedule change (accepted invitee) | Unit + E2E (`commitments-and-schedule.spec.ts`, `test/api.e2e.cjs`) | Cancel revokes invite links/invitations and bumps `version`; accepted invitee can withdraw to `declined` before start | Passed | PASS |
| **TC-08** | Schedule & HTTP | Query personal schedule with `scope`, `status`, `filter`, `q`, `cursor`, `limit`, and `ETag` / `If-None-Match` | Unit + E2E (`commitments-and-schedule.spec.ts`, `config-and-common.spec.ts`, `test/api.e2e.cjs`) | Returns cursor-paginated items with `serverNow`; matching `If-None-Match` returns `304 Not Modified` (ignoring changing `serverNow`) | Passed | PASS |
| **TC-09** | Invitations & Access | Pending inbox, preview/respond by token with matching vs. wrong email, outsider access to commitment details, resend 60s cooldown | Unit + E2E (`invitations-participation-mail.spec.ts`, `test/api.e2e.cjs`) | Pending invitee sees minimal preview (no roster/outcomes); wrong email or outsider receives generic `404`/`403` without leaking roster; resend enforces 60s cooldown + idempotency | Passed | PASS |
| **TC-10** | Participation | Check-in window boundaries `[start - 5m, end)`, `on_time` (`<= start + 5m`) vs. `late` (`> start + 5m`), creator must check in explicitly | Unit + E2E (`config-and-common.spec.ts`, `invitations-participation-mail.spec.ts`, `test/api.e2e.cjs`) | Rejects check-in before `start - 5m` or at/after `end` (`WINDOW_CLOSED`); classifies strictly using server clock | Passed | PASS |
| **TC-11** | Participation | Self-report outcome (`left_early` before `end`, `completed` at/after `end`, check-in required, conflict on opposite value) | Unit + E2E (`invitations-participation-mail.spec.ts`, `test/api.e2e.cjs`) | Rejects outcome without check-in or `completed` before `end`; same outcome is idempotent; conflicting outcome returns `409` | Passed | PASS |
| **TC-12** | Mobile Reliability | Idempotency replay (`Idempotency-Key`) with identical vs. mutated payload | Unit + E2E (`config-and-common.spec.ts`, `test/api.e2e.cjs`) | Replays original committed response on identical payload (regardless of JSON key order); rejects mismatched payload with `409` | Passed | PASS |
| **TC-13** | Mail Outbox | Outbox enqueue in transaction, atomic lease claim, backoff retry up to 5 attempts, Mailjet HTTPS API & error surfacing, graceful drain | Unit (`invitations-participation-mail.spec.ts`) | Retries transient failures with backoff, marks terminal `failed` at attempt 5, awaits in-flight flush on shutdown | Passed | PASS |
| **TC-14** | Security & Ops | Fail-fast production env checks, invite token redaction in logs & Sentry, `/health/ready` 503 on DB outage/shutdown, global rate limiting | Unit + E2E (`config-and-common.spec.ts`, `test/foundation.test.cjs`, `module-wiring.spec.ts`) | Rejects weak prod secrets or `CORS_ORIGINS=*`; replaces `/by-token/<token>` with `[REDACTED]` in logs and Sentry; returns 503 when DB down | Passed | PASS |
| **TC-15** | Production Smoke | Live Render deployment (`GET /health`, `POST /api/v1/auth/otp/request`, real email delivery to `@hcmut.edu.vn`, `POST /api/v1/auth/otp/verify`) | Manual Production Test (`2026-12-07`) | `GET /health` 200 OK (`db: "up"`), OTP delivered to real inbox, OTP verified returning JWT `accessToken` + `refreshToken` | Passed (`~73ms` health response, real OTP received via Mailjet HTTPS, JWT issued) | PASS |

---

## 4. Issues Identified & Resolved During QA and Deployment

| Issue Found | How Detected | Root Cause | Resolution & Evidence |
| --- | --- | --- | --- |
| OTP attempt counter could roll back on error & refresh token race condition | Security & concurrency review | Transaction threw before persisting failed OTP attempt; missing row lock on refresh token | Fixed with non-throwing failure return inside transaction + `FOR UPDATE` row lock (PR #1, PR #10) |
| Invite link tokens could appear in HTTP access/error logs | Logging security review | Raw `request.url` logged on `/invitations/by-token/:token` | Added `redactSensitiveUrl` applied to `RequestContextInterceptor`, `AllExceptionsFilter`, and `Sentry` (PR #9, PR #14) |
| Missing SMTP timeouts & abrupt outbox termination on shutdown | Resilience audit | Default `nodemailer` socket had no timeout; interval worker did not wait for in-flight flush | Added explicit SMTP timeouts (10s/15s) and graceful `onModuleDestroy` drain (PR #13) |
| **Production SMTP `Connection timeout` in `mail_outbox`** | **Production Smoke Test on Render Free (`2026-12-07`)** | **Render Free tier blocks outbound SMTP ports `25`, `465`, and `587`** | Added `MailjetHttpMailTransport` (Send API v3.1 over HTTPS port `443`) using existing `MailTransport` Strategy Pattern; verified real OTP delivery to `@hcmut.edu.vn` (PR #16) |

---

## 5. Supporting Links & Artifacts (Fill in Before Final Submission)
- **GitHub Actions CI Runs:** `https://github.com/Lockin-4everyung/lockin-backend/actions`
- **Coverage Artifact:** Downloadable `jest-coverage-report` from the latest passing workflow run on `main`.
- **Production Health Check:** `https://lockin-backend-mgme.onrender.com/health`
- **Production Swagger UI:** `https://lockin-backend-mgme.onrender.com/api/docs`
