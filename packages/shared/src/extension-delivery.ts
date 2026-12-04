/*
 * The result codes of the browser extension's delivery
 * (`extension_links.last_delivery_code`, the `result` / `error` of
 * `/api/ext/steam-renew`, `steam-session` and `buff-session`), in one place.
 *
 * Until 2026-11 they were free strings on three sides: the server passed on
 * any `[a-z0-9_]+` message, the page looked one up by name and fell back to
 * "failed (code)", and nine codes had no text at all. A new code is added here
 * first; the compiler then names the server places, and a test the missing
 * text (docs/STATE-MACHINES.md).
 */

/** Transient Steam failures of a renewal: nothing is wrong with the token, trying later may work. */
export const TRANSIENT_DELIVERY_CODES = [
  "renew_unavailable",
  "renew_unreachable",
  "renew_unexpected_response",
  "renew_no_session",
  "renew_session_expired",
  "renew_rate_limited",
] as const;

/**
 * Every code a delivery can end in.
 *
 * - Done: `stored`, `unchanged`, `not_needed`, `no_inventory`.
 * - Try again: `busy` (409), the transient codes (503 with `Retry-After`),
 *   `credentials_unavailable` (503).
 * - The user has to act: the consent, token, cookie and Buff163 codes.
 * - `access_failed`: anything the server did not name; the message is never passed on.
 */
export const DELIVERY_CODES = [
  "stored",
  "unchanged",
  "not_needed",
  "no_inventory",
  "busy",
  "consent_outdated",
  "credentials_unavailable",
  "inventory_not_found",
  "renew_token_missing",
  "renew_token_is_session",
  "renew_token_wrong_account",
  "renew_token_expired",
  "renew_token_expires_soon",
  "renew_token_rejected",
  "renew_session_invalid",
  ...TRANSIENT_DELIVERY_CODES,
  "steam_cookie_missing",
  "steam_cookie_wrong_account",
  "steam_session_expired",
  "buff_not_enabled",
  "buff_cookie_invalid",
  "buff_login_required",
  "access_failed",
] as const;
export type DeliveryCode = (typeof DELIVERY_CODES)[number];
export type TransientDeliveryCode = (typeof TRANSIENT_DELIVERY_CODES)[number];

export function isDeliveryCode(value: unknown): value is DeliveryCode {
  return typeof value === "string" && (DELIVERY_CODES as readonly string[]).includes(value);
}

/** Whether a later attempt may work without the user doing anything (answered 503 with `Retry-After`). */
export function isTransientDeliveryCode(value: unknown): value is TransientDeliveryCode {
  return typeof value === "string" && (TRANSIENT_DELIVERY_CODES as readonly string[]).includes(value);
}

/** What the server asks a client to wait after a transient failure, in seconds, when Steam named no time. */
export const DELIVERY_RETRY_AFTER_SEC = 900;
/** Bounds for a wait taken from Steam's cooldown. */
export const DELIVERY_RETRY_AFTER_MIN_SEC = 60;
export const DELIVERY_RETRY_AFTER_MAX_SEC = 3600;

/** The `Retry-After` to send: the cooldown when known, within bounds, else the default. */
export function deliveryRetryAfter(cooldownSec?: number): number {
  if (!cooldownSec || !Number.isFinite(cooldownSec)) return DELIVERY_RETRY_AFTER_SEC;
  return Math.min(DELIVERY_RETRY_AFTER_MAX_SEC, Math.max(DELIVERY_RETRY_AFTER_MIN_SEC, Math.ceil(cooldownSec)));
}
