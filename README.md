# LockIn Backend API

REST API backend cho ứng dụng di động **LockIn** — nền tảng cam kết học tập theo nhóm nhỏ (tạo buổi hẹn học → mời bạn bằng link gắn email → RSVP → check-in theo giờ chuẩn server → tự báo kết quả).

> Bản demo lưu trong bộ nhớ (tuần 4) vẫn được lưu trữ trên nhánh `bt-week4`.

---

## 1. Tổng quan dự án

### Tech Stack
- **Runtime & Framework**: Node.js 22, TypeScript 5.9, NestJS 11 (`@nestjs/platform-express`)
- **Database & ORM**: PostgreSQL 17, Prisma 6
- **Auth & Security**: Email OTP (6 số), JWT Access Token + Opaque Refresh Token rotation (có Token Family reuse detection), `helmet`, `compression`, `@nestjs/throttler`
- **Observability & CI/CD**: Structured JSON logging (`X-Request-Id`), Sentry error tracking (`@sentry/node`), GitHub Actions CI/CD (format, build, Jest coverage ≥ 70%, PostgreSQL E2E, Render Deploy Hook)
- **API Docs**: OpenAPI 3 / Swagger (`/api/docs`, `/api/docs-json`)

### Kiến trúc & Design Patterns nổi bật
- **Modular NestJS Architecture**: Chia module độc lập theo domain (`AuthModule`, `UsersModule`, `CommitmentsModule`, `InvitationsModule`, `ParticipationModule`, `HealthModule`) và hạ tầng (`AppConfigModule`, `PrismaModule`, `CommonModule`, `MailModule`).
- **Repository + Mapper + Lightweight CQRS**: Tách truy vấn Prisma (`CommitmentsRepository`), chuyển đổi DTO (`CommitmentsMapper`) và truy vấn đọc tối ưu có cursor pagination (`ScheduleQueryService`).
- **Idempotency Pattern**: Bảo vệ các thao tác ghi trên mạng mobile chập chờn qua `Idempotency-Key` + `pg_advisory_xact_lock` + `command_receipts` (canonical SHA-256 payload hash).
- **Concurrency Control**: Kết hợp Pessimistic Lock (`SELECT ... FOR UPDATE`) cho state transition và Optimistic Lock (`version`) cho cập nhật buổi học.
- **Transactional Mail Outbox & Strategy Pattern**: Ghi email vào bảng `mail_outbox` trong cùng DB transaction và xử lý bằng atomic lease claim (`FOR UPDATE SKIP LOCKED`), tách transport qua `MAIL_TRANSPORT` (`SMTP` / `FileCapture` / `DevLog`).
- **Mobile-friendly HTTP**: Prefix version `/api/v1/*`, `ETag`/`304 Not Modified` cho polling, `X-Server-Time` đồng bộ đồng hồ, `X-Request-Id` truy vết và error contract thống nhất (`AllExceptionsFilter`).

### Cấu trúc thư mục
```text
lockin-backend/
├── .github/workflows/ci.yml   # GitHub Actions CI/CD (format, build, Jest coverage, E2E, deploy hook)
├── prisma/
│   ├── schema.prisma          # Data model (User, OtpChallenge, RefreshToken, Commitment, Membership, Invitation, InviteLink, CheckIn, Outcome, CommandReceipt, MailOutbox)
│   └── migrations/            # SQL migrations
├── src/
│   ├── auth/                  # Email OTP, JWT AuthGuard (APP_GUARD + @Public), refresh token rotation
│   ├── users/                 # Profile (/api/v1/me)
│   ├── commitments/           # CRUD commitment, cancel, withdraw, Repository, Mapper, ScheduleQueryService
│   ├── invitations/           # Pending inbox, preview/respond by token or ID, /invite/:token page, resend cooldown
│   ├── participation/         # Check-in window classification & self-report outcome
│   ├── mail/                  # MailService, MailOutboxService, MailTemplateService, transports/
│   ├── common/                # Error codes, AllExceptionsFilter, Sentry, EtagInterceptor, RequestContextInterceptor, Pipes, Decorators, IdempotencyService, TokenCryptoService
│   ├── config/                # Fail-fast env validation (@nestjs/config)
│   ├── health/                # /health, /health/live, /health/ready
│   └── prisma/                # PrismaService & row lock helper
├── test/                      # Unit tests (Jest + @nestjs/testing) & HTTP E2E tests (node:test)
├── docs/
│   ├── testing-evidence.md    # Báo cáo chiến lược kiểm thử, test matrix & coverage (Mục 3.5 & 7)
│   ├── usage-metrics-queries.sql # Bộ SQL trích xuất Usage Metrics ẩn danh cho Supabase (Mục 4.3)
│   └── report-backend-draft.md # Bản nháp phần Backend cho báo cáo Assignment 3 (Mục 2.2, 2.5, 5.2)
├── Dockerfile                 # Multi-stage production container image
├── docker-compose.yml         # PostgreSQL 17 local (port 5434)
├── render.yaml                # Cấu hình deploy Render
└── AI_ASSISTANCE.md           # Khai báo minh bạch mức độ hỗ trợ của AI (L0–L3)
```

---

## 2. Chạy nhanh trên máy local (Quickstart)

### Yêu cầu môi trường
- **Node.js 22.x** và **npm** (có thể dùng `nvm use` theo `.node-version`)
- **Docker** hoặc **Podman** có Compose provider (để chạy PostgreSQL 17)

### Các bước dựng & chạy trong ~1 phút

```bash
# 1. Clone repo và vào thư mục dự án
git clone git@github.com:Lockin-4everyung/lockin-backend.git
cd lockin-backend

# 2. Tạo file biến môi trường local
cp .env.example .env

# 3. Khởi động PostgreSQL 17 (chọn 1 trong 2 lệnh tùy công cụ máy bạn)
docker compose up -d postgres
# hoặc dùng Podman:
# podman compose up -d postgres

# 4. Cài dependencies
npm ci

# 5. Chạy Prisma migrations
npm run prisma:deploy

# 6. Build và khởi chạy server
npm start
```

Khi server lên thành công, console sẽ in:
```text
[Nest] ... LOG [Bootstrap] Swagger: http://[::1]:3000/api/docs
```

### Kiểm tra nhanh ngay sau khi chạy
- **Health check (DB + server time)**: <http://localhost:3000/health>
- **Liveness / Readiness**: <http://localhost:3000/health/live>, <http://localhost:3000/health/ready>
- **Swagger UI**: <http://localhost:3000/api/docs>
- **OpenAPI JSON**: <http://localhost:3000/api/docs-json>

### Mẹo test đăng nhập OTP ở local không cần SMTP thật
Mặc định nếu để trống `SMTP_HOST`, server sẽ không gửi mail ra ngoài (và không in mã OTP ra log để tránh lộ thông tin). Để đọc mã OTP và link mời khi dev local, thêm dòng sau vào `.env` rồi restart server:

```env
MAIL_CAPTURE_FILE="/tmp/lockin-mail.jsonl"
```

Sau đó gọi thử API xin OTP và xem mã trong file capture:

```bash
curl -X POST http://localhost:3000/api/v1/auth/otp/request \
  -H "Content-Type: application/json" \
  -d '{"email":"dev@hcmut.edu.vn"}'

tail -n 1 /tmp/lockin-mail.jsonl
```

---

## 3. Biến môi trường chính (`.env`)

Xem danh sách đầy đủ trong [`.env.example`](./.env.example).

| Biến | Mặc định local | Ghi chú |
| --- | --- | --- |
| `PORT` | `3000` | Cổng HTTP server (`0..65535`) |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `DATABASE_URL` | `postgresql://lockin:lockin_dev@127.0.0.1:5434/lockin?schema=public` | Kết nối PostgreSQL (port `5434` khớp `docker-compose.yml`) |
| `JWT_ACCESS_SECRET` | Dev fallback (chỉ non-prod) | **Bắt buộc ≥ 32 ký tự** ở `production` |
| `INVITE_TOKEN_SECRET` | Dùng theo `JWT_ACCESS_SECRET` ở dev | **Bắt buộc ≥ 32 ký tự** ở `production`; không đổi nếu chưa migrate link cũ |
| `JWT_ACCESS_TTL_SECONDS` | `900` (15 phút) | Thời hạn Access Token |
| `JWT_REFRESH_TTL_SECONDS` | `2592000` (30 ngày) | Thời hạn Refresh Token |
| `INVITE_LINK_BASE_URL` | `lockin://invite` | Base URL link mời gửi trong email (server ghép `<base>/<token>`). **Production nên đặt `https://<host>/invite`** để Gmail/Zalo bấm được; trang `GET /invite/:token` sẽ mở app qua `lockin://invite/<token>` |
| `MAILJET_API_KEY` / `MAILJET_SECRET_KEY` | Rỗng | Gửi email qua Mailjet Send API v3.1 (HTTPS 443 — khuyên dùng trên Render Free vì chặn cổng SMTP) |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM` | Rỗng | Cấu hình SMTP thật (dùng khi không đặt Mailjet API) |
| `MAIL_CAPTURE_FILE` | Rỗng | Chỉ hoạt động ở non-production; ghi mail ra JSONL để dev/test |
| `CORS_ORIGINS` | `*` ở dev, đóng ở prod | Danh sách origin cách nhau bằng dấu phẩy ở production |
| `ENABLE_SWAGGER` | `true` ở dev, `false` ở prod | Bật/tắt `/api/docs` |
| `THROTTLE_TTL_MS` / `THROTTLE_LIMIT` | `60000` / `120` | Giới hạn rate limit theo IP |
| `MAIL_OUTBOX_POLL_INTERVAL_MS` | `5000` (`30000` trên Render) | Chu kỳ kiểm tra retry bảng `mail_outbox` (tăng lên nếu dùng serverless DB free) |
| `SENTRY_DSN` / `SENTRY_TRACES_SAMPLE_RATE` | Rỗng / `0.2` ở prod | Bật theo dõi lỗi 5xx và performance trên Sentry (URL đã redact token nhạy cảm) |

---

## 4. Các lệnh npm thường dùng

| Lệnh | Chức năng |
| --- | --- |
| `npm start` | Build (`prisma generate` + `tsc`) và chạy `dist/main.js` |
| `npm run build` | Generate Prisma Client và compile TypeScript |
| `npm run build:watch` | Biên dịch TypeScript chế độ watch |
| `npm run prisma:migrate` | Tạo và áp dụng migration mới trong quá trình phát triển |
| `npm run prisma:deploy` | Áp dụng các migration đã commit (dùng cho local setup & CI/CD) |
| `npm test` | Build + chạy toàn bộ Unit tests (có coverage) và E2E tests |
| `npm run test:unit` | Chỉ chạy unit tests bằng Jest (`test/unit/*.spec.ts`, không cần DB) |
| `npm run test:cov` | Chạy Jest unit tests kèm báo cáo coverage (ngưỡng tối thiểu 70%) |
| `npm run test:e2e` | Chạy E2E tests qua HTTP thật với PostgreSQL |
| `npm run format:check` | Kiểm tra format code bằng Prettier |

---

## 5. Tổng quan API (`/api/v1`)

Mọi route (trừ `/health*`, `/invite/:token`, `/api/v1/auth/otp/*`, `/api/v1/auth/refresh`) đều yêu cầu header `Authorization: Bearer <accessToken>`.

| Nhóm | Đường dẫn | Chức năng |
| --- | --- | --- |
| **Health** | `GET /health`, `GET /health/live`, `GET /health/ready` | Liveness & readiness probes (không gắn prefix version) |
| **Invite page** | `GET /invite/:token` | Trang HTML công khai (không gắn prefix, không cần đăng nhập) chuyển link mời https sang app `lockin://invite/<token>`; token sai định dạng → `404` |
| **Auth** | `POST /api/v1/auth/otp/request`, `POST /api/v1/auth/otp/verify` | Gửi & xác thực email OTP 6 số (tối đa 5 lần sai) |
| **Auth** | `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout` | Xoay vòng refresh token (có reuse detection) & đăng xuất |
| **Users** | `GET /api/v1/me`, `PATCH /api/v1/me` | Xem và cập nhật `displayName` |
| **Commitments** | `POST /api/v1/commitments`, `GET /api/v1/commitments/:id`, `PATCH /api/v1/commitments/:id` | Tạo, xem (`ETag`/`304`), cập nhật buổi học (yêu cầu `version`) |
| **Commitments** | `POST /api/v1/commitments/:id/cancel`, `POST /api/v1/commitments/:id/withdraw` | Hủy buổi (creator) hoặc rút lui sau đổi lịch (invitee) |
| **Schedule** | `GET /api/v1/schedule` | Lịch sắp tới / lịch sử, hỗ trợ `scope`, `status`, `filter`, `q`, `cursor`, `limit` (`ETag`/`304`); mỗi item có `creatorName` (tên hiển thị người tạo, `null` nếu chưa đặt) |
| **Invitations** | `GET /api/v1/me/invitations?status=pending` | Hộp thư lời mời còn hạn của tài khoản đăng nhập |
| **Invitations** | `GET /api/v1/me/invitations/:invitationId`, `POST /api/v1/me/invitations/:invitationId/respond` | Xem & trả lời lời mời từ danh sách theo `id` (cùng nội dung, luật, mã lỗi và idempotency như luồng theo token; chỉ đúng email được mời) |
| **Invitations** | `GET /api/v1/invitations/by-token/:token`, `POST /api/v1/invitations/by-token/:token/respond` | Xem & trả lời (`accept` / `decline`) theo đúng email được mời |
| **Invitations** | `POST /api/v1/commitments/:id/invitations/:invitationId/resend` | Gửi lại email mời (cooldown 60 giây) |
| **Participation** | `POST /api/v1/commitments/:id/check-in`, `POST /api/v1/commitments/:id/outcome` | Điểm danh (`startsAt - 5m` đến `< endsAt`) & báo `left_early` / `completed` |

### Quy ước quan trọng cho Mobile Client
- **Idempotency**: Gửi `Idempotency-Key` (tối đa 128 ký tự) cho các thao tác ghi có khai báo trên Swagger để retry an toàn khi rớt mạng.
- **Thời gian**: Mọi trường ngày giờ dùng ISO 8601 có timezone; `displayTimezone` phải là IANA timezone hợp lệ (vd: `Asia/Ho_Chi_Minh`). Đọc header `X-Server-Time` hoặc `serverNow` để đồng bộ countdown.
- **Lỗi chuẩn hóa**: Mọi lỗi trả về dạng `{ statusCode, code, message, error, requestId }` (`VALIDATION_ERROR`, `AUTH_REQUIRED`, `INVALID_OTP`, `RATE_LIMITED`, `VERSION_CONFLICT`, `WINDOW_CLOSED`, ...).

---

## 6. Kiểm thử & Lưu ý vận hành

```bash
# Nên trỏ DATABASE_URL tới database test riêng (không chạy trên DB production)
npm run prisma:deploy
npm test
```

- Suite E2E khởi chạy server HTTP thật trên cổng ngẫu nhiên (`PORT=0`), dùng `MAIL_CAPTURE_FILE` tạm trong `/tmp` và ghi dữ liệu test vào PostgreSQL. Nếu bạn có cấu hình `SMTP_HOST` trong `.env`, hãy đặt `SMTP_HOST=""` khi chạy test.
- **CI/CD (`.github/workflows/ci.yml`)**: Tự động chạy trên mọi PR và push vào `main`: `format:check` → `build` → `prisma:deploy` (PostgreSQL 17 service container) → `test:cov` (upload coverage artifact + job summary) → `test:e2e`. Khi push vào `main` pass toàn bộ test, job `deploy` sẽ kích hoạt `RENDER_DEPLOY_HOOK_URL` (nếu đã cấu hình trong GitHub Secrets).
- **Deploy production**: `AppConfigModule` sẽ từ chối khởi động (fail-fast) nếu thiếu `DATABASE_URL`, `JWT_ACCESS_SECRET` hoặc `INVITE_TOKEN_SECRET` (hoặc secret < 32 ký tự / dùng giá trị mẫu). Xem cấu hình triển khai mẫu tại [`render.yaml`](./render.yaml) và [`Dockerfile`](./Dockerfile).
  - **Bắt buộc cấu hình dịch vụ gửi email thật** trên production: dùng **Mailjet HTTPS API (`MAILJET_API_KEY`, `MAILJET_SECRET_KEY`, `MAIL_FROM`)** trên Render Free (vì Render Free chặn cổng SMTP 25/465/587), hoặc dùng `SMTP_*` trên VPS/paid plan.
  - Đặt `INVITE_LINK_BASE_URL=https://<host>/invite` để email mời chứa link https bấm được trong Gmail/Zalo; mặc định `lockin://invite` vẫn giữ nguyên cho môi trường dev/test.
  - Cấu hình `SENTRY_DSN` để theo dõi lỗi 5xx; mọi URL chứa invite token (`/invitations/by-token/*`, `/invite/*`) đều được che (`[REDACTED]`) trước khi log hoặc gửi lên Sentry.
  - Nếu chạy trên free-tier (vd Render Free), có thể ping định kỳ `GET /health/live` (không truy vấn DB) để hạn chế cold start trong giai đoạn đánh giá/demo.
