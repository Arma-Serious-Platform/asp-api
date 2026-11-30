export const SESSION_COOKIE_NAME =
  process.env.SESSION_COOKIE_NAME ?? 'sessionId';

function parseDays(value: string | undefined, fallback: number, min: number) {
  const days = Number(value?.trim() || NaN);

  return Number.isFinite(days) && days >= min ? days : fallback;
}

/** Days of inactivity before a session expires; activity extends it. */
export const SESSION_TTL_DAYS =
  parseDays(process.env.SESSION_TTL_DAYS, 7, 0) || 7;

/** Days after login when a session ends regardless of activity; 0 = no limit. */
export const SESSION_MAX_AGE_DAYS = parseDays(
  process.env.SESSION_MAX_AGE_DAYS,
  30,
  0,
);

// Access and refresh JWTs carry `tokenType`. Any other JWT signed with the same
// JWT_SECRET (2FA login, Steam link) has no such claim and must be rejected
// wherever an access or refresh token is expected.
export const JWT_ACCESS_TOKEN_TYPE = 'access';

export const JWT_REFRESH_TOKEN_TYPE = 'refresh';
