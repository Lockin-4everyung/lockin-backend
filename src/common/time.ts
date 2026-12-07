const FIVE_MINUTES_MS = 5 * 60 * 1000;

export type EffectiveCommitmentStatus = 'scheduled' | 'active' | 'ended' | 'cancelled';

/**
 * Computes the effective session lifecycle status from authoritative server time.
 */
export function computeEffectiveStatus(
  startsAt: Date,
  endsAt: Date,
  cancelledAt: Date | null,
  tServer: Date,
): EffectiveCommitmentStatus {
  if (cancelledAt !== null) {
    return 'cancelled';
  }
  const nowMs = tServer.getTime();
  if (nowMs < startsAt.getTime()) {
    return 'scheduled';
  }
  if (nowMs < endsAt.getTime()) {
    return 'active';
  }
  return 'ended';
}

/**
 * Returns the UTC instant when check-in opens (startsAt - 5 minutes).
 */
export function getCheckInOpenAt(startsAt: Date): Date {
  return new Date(startsAt.getTime() - FIVE_MINUTES_MS);
}

/**
 * Returns the UTC instant after which check-ins become late (startsAt + 5 minutes).
 */
export function getOnTimeDeadline(startsAt: Date): Date {
  return new Date(startsAt.getTime() + FIVE_MINUTES_MS);
}

/**
 * Creator can edit or cancel strictly before check-in opens (startsAt - 5 minutes).
 */
export function isBeforeModifyCutoff(
  startsAt: Date,
  cancelledAt: Date | null,
  tServer: Date,
): boolean {
  if (cancelledAt !== null) {
    return false;
  }
  return tServer.getTime() < getCheckInOpenAt(startsAt).getTime();
}

/**
 * Classifies server-received check-in time within [startsAt - 5m, endsAt).
 * Returns null if outside the valid check-in window.
 */
export function classifyCheckInTime(
  startsAt: Date,
  endsAt: Date,
  tServer: Date,
): 'on_time' | 'late' | null {
  const nowMs = tServer.getTime();
  const openMs = getCheckInOpenAt(startsAt).getTime();
  const endMs = endsAt.getTime();
  if (nowMs < openMs || nowMs >= endMs) {
    return null;
  }
  return nowMs <= getOnTimeDeadline(startsAt).getTime() ? 'on_time' : 'late';
}
