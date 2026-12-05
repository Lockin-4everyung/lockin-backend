import { SetMetadata } from '@nestjs/common';

export const ROUTE_THROTTLE_LIMIT_KEY = 'routeThrottleLimit';

/**
 * Caps the default throttler limit on a sensitive route (never exceeding the global THROTTLE_LIMIT).
 */
export const RouteThrottleLimit = (limit: number) => SetMetadata(ROUTE_THROTTLE_LIMIT_KEY, limit);
