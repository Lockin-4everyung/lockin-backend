-- =============================================================================
-- LockIn Backend — Anonymized Usage & Reliability Metrics Queries
-- Target: Supabase PostgreSQL SQL Editor (Assignment 3 — Section 4.3 & 4.5)
--
-- PRIVACY NOTICE:
--   These queries return ONLY aggregate counts and percentages.
--   No participant emails, display names, or private commitment purposes are selected.
--
-- HOW TO USE:
--   1. Update `pilot_start` and `team_emails` in each query to exclude internal
--      developer/smoke-test accounts before running for the final report.
--   2. Run each block in Supabase -> SQL Editor and record the outputs for
--      Section 2.6 & Section 4.3 of the final report.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- 1. Overall Adoption & Commitment Lifecycle Summary
-- -----------------------------------------------------------------------------
WITH config AS (
  SELECT
    TIMESTAMPTZ '2026-12-07 00:00:00+07' AS pilot_start,
    ARRAY[
      -- Add internal team emails below to exclude developer test accounts:
      'dev-placeholder@example.com'
    ]::text[] AS team_emails
),
external_users AS (
  SELECT u.id
  FROM users u, config c
  WHERE u.created_at >= c.pilot_start
    AND NOT (LOWER(u.email) = ANY(c.team_emails))
),
pilot_commitments AS (
  SELECT cm.*
  FROM commitments cm, config c
  WHERE cm.created_at >= c.pilot_start
    AND cm.creator_id IN (SELECT id FROM external_users)
)
SELECT
  (SELECT COUNT(*) FROM external_users) AS total_external_users,
  COUNT(*) AS total_commitments_created,
  COUNT(*) FILTER (WHERE cancelled_at IS NOT NULL) AS cancelled_commitments,
  COUNT(*) FILTER (WHERE cancelled_at IS NULL AND ends_at <= NOW()) AS completed_window_commitments,
  COUNT(*) FILTER (WHERE schedule_changed_at IS NOT NULL) AS rescheduled_commitments,
  ROUND(AVG(EXTRACT(EPOCH FROM (ends_at - starts_at)) / 60.0)::numeric, 1) AS avg_session_duration_minutes
FROM pilot_commitments;


-- -----------------------------------------------------------------------------
-- 2. Invitation & RSVP Conversion Rate (Matches Product Rules: RSVP Rate)
--    Includes time from invitation creation to response (Invite-to-RSVP elapsed)
-- -----------------------------------------------------------------------------
WITH config AS (
  SELECT
    TIMESTAMPTZ '2026-12-07 00:00:00+07' AS pilot_start,
    ARRAY['dev-placeholder@example.com']::text[] AS team_emails
),
pilot_invites AS (
  SELECT
    i.id,
    i.created_at AS invited_at,
    i.revoked_at,
    m.response,
    m.responded_at,
    cm.starts_at,
    cm.cancelled_at
  FROM invitations i
  JOIN memberships m ON m.id = i.membership_id
  JOIN commitments cm ON cm.id = i.commitment_id
  JOIN users creator ON creator.id = cm.creator_id
  CROSS JOIN config c
  WHERE i.created_at >= c.pilot_start
    AND NOT (LOWER(creator.email) = ANY(c.team_emails))
    AND i.revoked_at IS NULL
    AND cm.cancelled_at IS NULL
)
SELECT
  COUNT(*) AS total_valid_invitations,
  COUNT(*) FILTER (WHERE response = 'accepted') AS accepted_count,
  COUNT(*) FILTER (WHERE response = 'declined') AS declined_count,
  COUNT(*) FILTER (WHERE response = 'pending' AND starts_at <= NOW()) AS expired_count,
  COUNT(*) FILTER (WHERE response = 'pending' AND starts_at > NOW()) AS still_pending_count,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE response IN ('accepted', 'declined'))
    / NULLIF(COUNT(*), 0),
    1
  ) AS rsvp_response_rate_pct,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE response = 'accepted')
    / NULLIF(COUNT(*), 0),
    1
  ) AS accept_rate_pct,
  ROUND(
    (PERCENTILE_CONT(0.5) WITHIN GROUP (
      ORDER BY EXTRACT(EPOCH FROM (responded_at - invited_at)) / 60.0
    ) FILTER (WHERE responded_at IS NOT NULL))::numeric,
    1
  ) AS median_invite_to_rsvp_minutes
FROM pilot_invites;


-- -----------------------------------------------------------------------------
-- 3. Check-In Attendance Rate (On-Time vs. Late vs. Not Confirmed)
--    Denominator: Accepted participant-sessions on non-cancelled, ended sessions
-- -----------------------------------------------------------------------------
WITH config AS (
  SELECT
    TIMESTAMPTZ '2026-12-07 00:00:00+07' AS pilot_start,
    ARRAY['dev-placeholder@example.com']::text[] AS team_emails
),
ended_accepted AS (
  SELECT
    m.id AS membership_id,
    m.role,
    ci.classification
  FROM memberships m
  JOIN commitments cm ON cm.id = m.commitment_id
  JOIN users creator ON creator.id = cm.creator_id
  LEFT JOIN check_ins ci ON ci.membership_id = m.id
  CROSS JOIN config c
  WHERE cm.created_at >= c.pilot_start
    AND NOT (LOWER(creator.email) = ANY(c.team_emails))
    AND cm.cancelled_at IS NULL
    AND cm.ends_at <= NOW()
    AND m.response = 'accepted'
)
SELECT
  COUNT(*) AS accepted_participant_sessions,
  COUNT(*) FILTER (WHERE classification = 'on_time') AS on_time_count,
  COUNT(*) FILTER (WHERE classification = 'late') AS late_count,
  COUNT(*) FILTER (WHERE classification IS NULL) AS not_confirmed_count,
  ROUND(100.0 * COUNT(*) FILTER (WHERE classification = 'on_time') / NULLIF(COUNT(*), 0), 1) AS on_time_rate_pct,
  ROUND(100.0 * COUNT(*) FILTER (WHERE classification IS NOT NULL) / NULLIF(COUNT(*), 0), 1) AS total_checkin_rate_pct
FROM ended_accepted;


-- -----------------------------------------------------------------------------
-- 4. Self-Reported Outcome Rate (Completed vs. Left Early vs. Unconfirmed)
-- -----------------------------------------------------------------------------
WITH config AS (
  SELECT
    TIMESTAMPTZ '2026-12-07 00:00:00+07' AS pilot_start,
    ARRAY['dev-placeholder@example.com']::text[] AS team_emails
),
ended_accepted AS (
  SELECT
    m.id AS membership_id,
    o.value AS outcome_value
  FROM memberships m
  JOIN commitments cm ON cm.id = m.commitment_id
  JOIN users creator ON creator.id = cm.creator_id
  LEFT JOIN outcomes o ON o.membership_id = m.id
  CROSS JOIN config c
  WHERE cm.created_at >= c.pilot_start
    AND NOT (LOWER(creator.email) = ANY(c.team_emails))
    AND cm.cancelled_at IS NULL
    AND cm.ends_at <= NOW()
    AND m.response = 'accepted'
)
SELECT
  COUNT(*) AS accepted_participant_sessions,
  COUNT(*) FILTER (WHERE outcome_value = 'completed') AS completed_count,
  COUNT(*) FILTER (WHERE outcome_value = 'left_early') AS left_early_count,
  COUNT(*) FILTER (WHERE outcome_value IS NULL) AS unconfirmed_outcome_count,
  ROUND(100.0 * COUNT(*) FILTER (WHERE outcome_value IS NOT NULL) / NULLIF(COUNT(*), 0), 1) AS outcome_report_rate_pct
FROM ended_accepted;


-- -----------------------------------------------------------------------------
-- 5. Continued Usage / Returning Users (Users active in >= 2 commitments)
-- -----------------------------------------------------------------------------
WITH config AS (
  SELECT
    TIMESTAMPTZ '2026-12-07 00:00:00+07' AS pilot_start,
    ARRAY['dev-placeholder@example.com']::text[] AS team_emails
),
user_activity AS (
  SELECT
    m.user_id,
    COUNT(DISTINCT m.commitment_id) AS accepted_sessions
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  JOIN commitments cm ON cm.id = m.commitment_id
  CROSS JOIN config c
  WHERE cm.created_at >= c.pilot_start
    AND NOT (LOWER(u.email) = ANY(c.team_emails))
    AND m.response = 'accepted'
  GROUP BY m.user_id
)
SELECT
  COUNT(*) AS active_users,
  COUNT(*) FILTER (WHERE accepted_sessions >= 2) AS returning_users_2plus_sessions,
  ROUND(100.0 * COUNT(*) FILTER (WHERE accepted_sessions >= 2) / NULLIF(COUNT(*), 0), 1) AS returning_user_rate_pct,
  ROUND(AVG(accepted_sessions)::numeric, 2) AS avg_sessions_per_active_user
FROM user_activity;


-- -----------------------------------------------------------------------------
-- 6. Technical Reliability — Transactional Mail Outbox & Idempotency Receipts
-- -----------------------------------------------------------------------------
WITH config AS (
  SELECT TIMESTAMPTZ '2026-12-07 00:00:00+07' AS pilot_start
)
SELECT
  COUNT(*) AS total_emails_enqueued,
  COUNT(*) FILTER (WHERE status = 'sent') AS sent_count,
  COUNT(*) FILTER (WHERE status = 'pending') AS pending_count,
  COUNT(*) FILTER (WHERE status = 'failed') AS failed_count,
  ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'sent') / NULLIF(COUNT(*), 0), 1) AS delivery_success_rate_pct,
  ROUND(AVG(attempts)::numeric, 2) AS avg_delivery_attempts,
  ROUND(
    AVG(EXTRACT(EPOCH FROM (sent_at - created_at))) FILTER (WHERE sent_at IS NOT NULL)::numeric,
    2
  ) AS avg_send_latency_seconds
FROM mail_outbox, config
WHERE created_at >= pilot_start;


-- -----------------------------------------------------------------------------
-- 7. Command Idempotency Usage Breakdown (by command type)
-- -----------------------------------------------------------------------------
WITH config AS (
  SELECT TIMESTAMPTZ '2026-12-07 00:00:00+07' AS pilot_start
)
SELECT
  command,
  COUNT(*) AS total_idempotent_commands,
  COUNT(*) FILTER (WHERE status_code >= 200 AND status_code < 300) AS success_2xx_count
FROM command_receipts, config
WHERE created_at >= pilot_start
GROUP BY command
ORDER BY total_idempotent_commands DESC;
