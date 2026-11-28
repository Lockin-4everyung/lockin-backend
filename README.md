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

## API MVP

| Nhóm | Đường dẫn | Chức năng |
| --- | --- | --- |
| Auth | `POST /auth/otp/request`, `POST /auth/otp/verify` | Đăng nhập bằng email OTP |
| Auth | `POST /auth/refresh`, `POST /auth/logout`, `GET/PATCH /me` | Token và hồ sơ |
| Commitments | `POST /commitments`, `GET/PATCH /commitments/:id` | Tạo, xem hoặc cập nhật buổi học |
| Commitments | `POST /commitments/:id/cancel`, `POST /commitments/:id/withdraw` | Hủy buổi hoặc rút lui sau đổi lịch |
| Schedule | `GET /schedule` | Lịch cá nhân và lịch sử |
| Invitations | `GET /me/invitations?status=pending` | Lời mời còn hiệu lực của tài khoản đăng nhập, không trả token hay roster |
| Invitations | `GET /invitations/by-token/:token`, `POST /invitations/by-token/:token/respond` | Xem và trả lời lời mời theo email đăng nhập; `action` là `accept` hoặc `decline` |
| Invitations | `POST /commitments/:id/invitations/:invitationId/resend` | Người tạo gửi lại email sau thời gian chờ 60 giây |
| Participation | `POST /commitments/:id/check-in`, `POST /commitments/:id/outcome` | Xác nhận tham gia và báo `value` là `left_early` hoặc `completed` |

Gửi lại cùng `Idempotency-Key` và cùng payload cho các thao tác có khai báo header trong Swagger. PATCH commitment cần `version` hiện tại. Thời gian là ISO 8601 có timezone. Server mở check-in từ trước giờ bắt đầu 5 phút tới trước giờ kết thúc; `completed` chỉ báo được từ giờ kết thúc và cần check-in trước.

Link legacy chỉ lưu hash vẫn có thể dùng để RSVP nhưng không thể hiển thị lại hay gửi lại plaintext. Không đổi secret mã hóa link đang sử dụng nếu chưa có kế hoạch chuyển đổi dữ liệu. Trước khi deploy ngoài local, cấu hình PostgreSQL, SMTP và secrets riêng; không dùng các giá trị mẫu.

## Kiểm thử

Tạo database PostgreSQL riêng và trỏ `DATABASE_URL` đến database đó trước khi chạy:

```bash
npm run prisma:deploy
npm test
```

Suite chạy server HTTP thật và ghi dữ liệu kiểm thử; không chạy với database production. Nếu dùng SMTP thật trong môi trường phát triển, đặt `SMTP_HOST` rỗng cho lần chạy test.
