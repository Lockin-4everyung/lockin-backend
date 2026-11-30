# LockIn Backend API

Backend MVP dùng NestJS, TypeScript, Prisma và PostgreSQL. Bản demo lưu trong bộ nhớ vẫn nằm trên nhánh `bt-week4`.

## Chạy local

Yêu cầu Node.js 22, npm và Podman có Compose provider.

```bash
cp .env.example .env
podman compose up -d postgres
npm ci
npm run prisma:deploy
npm start
```

Swagger: <http://localhost:3000/api/docs>; OpenAPI JSON: <http://localhost:3000/api/docs-json>; kiểm tra database: <http://localhost:3000/health>. Dùng `Authorization: Bearer <accessToken>` cho các route cần đăng nhập. Cấu hình SMTP để gửi email thật; để trống SMTP khi chạy kiểm thử với mail capture.

## API MVP (`/api/v1`)

| Nhóm | Đường dẫn | Chức năng |
| --- | --- | --- |
| Health | `GET /health`, `GET /health/live`, `GET /health/ready` | Kiểm tra liveness/readiness (không gắn prefix version) |
| Auth | `POST /api/v1/auth/otp/request`, `POST /api/v1/auth/otp/verify` | Đăng nhập bằng email OTP |
| Auth | `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET/PATCH /api/v1/me` | Token và hồ sơ |
| Commitments | `POST /api/v1/commitments`, `GET/PATCH /api/v1/commitments/:id` | Tạo, xem (`ETag`/`304`) hoặc cập nhật buổi học |
| Commitments | `POST /api/v1/commitments/:id/cancel`, `POST /api/v1/commitments/:id/withdraw` | Hủy buổi hoặc rút lui sau đổi lịch |
| Schedule | `GET /api/v1/schedule` | Lịch cá nhân, lịch sử, cursor pagination (`ETag`/`304`) |
| Invitations | `GET /api/v1/me/invitations?status=pending` | Lời mời còn hiệu lực của tài khoản đăng nhập, không trả token hay roster |
| Invitations | `GET /api/v1/invitations/by-token/:token`, `POST /api/v1/invitations/by-token/:token/respond` | Xem và trả lời lời mời theo email đăng nhập; `action` là `accept` hoặc `decline` |
| Invitations | `POST /api/v1/commitments/:id/invitations/:invitationId/resend` | Người tạo gửi lại email sau thời gian chờ 60 giây |
| Participation | `POST /api/v1/commitments/:id/check-in`, `POST /api/v1/commitments/:id/outcome` | Xác nhận tham gia và báo `value` là `left_early` hoặc `completed` |

Gửi lại cùng `Idempotency-Key` và cùng payload cho các thao tác có khai báo header trong Swagger. PATCH commitment cần `version` hiện tại. Thời gian là ISO 8601 có timezone. Server mở check-in từ trước giờ bắt đầu 5 phút tới trước giờ kết thúc; `completed` chỉ báo được từ giờ kết thúc và cần check-in trước.

Link legacy chỉ lưu hash vẫn có thể dùng để RSVP nhưng không thể hiển thị lại hay gửi lại plaintext. Không đổi secret mã hóa link đang sử dụng nếu chưa có kế hoạch chuyển đổi dữ liệu. Trước khi deploy ngoài local, cấu hình PostgreSQL, SMTP và secrets riêng; không dùng các giá trị mẫu.

## Kiểm thử

Tạo database PostgreSQL riêng và trỏ `DATABASE_URL` đến database đó trước khi chạy:

```bash
npm run prisma:deploy
npm test
```

Suite chạy server HTTP thật và ghi dữ liệu kiểm thử; không chạy với database production. Nếu dùng SMTP thật trong môi trường phát triển, đặt `SMTP_HOST` rỗng cho lần chạy test.
