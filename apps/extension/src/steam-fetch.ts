/**
 * The only file that calls Steam and Buff163 with this browser's cookies
 * (docs/plans/browser-transport.md, CLAUDE.md "Gegenueber fremden Diensten").
 *
 * ForceBuy's server names a URL; this file runs it only when it is on the
 * fixed list in `checkTask`, only as a GET, and only for the Steam account
 * signed in here. A server that was taken over cannot point it anywhere else.
 */

const STEAM = "steamcommunity.com";
const BUFF = "buff.163.com";
/** Buff163: the login check and the user's own purchase and sale history, nothing else. */
const BUFF_PATHS = new Set(["/account/api/user/info", "/api/market/buy_order/history", "/api/market/sell_order/history"]);
const ID = /^7656119\d{10}$/;

/** Why a task is not run; the server hears the reason, never more. */
export type Refusal = "not_allowed" | "other_account" | "signed_out" | "buff_off";

/**
 * Whether a task may run: Steam's inventory (public view for any account),
 * the inventory history and market pages of the signed-in account, `/my/`
 * (who is signed in) and a custom URL's public profile XML. On Buff163 the
 * three paths in `BUFF_PATHS`, only once the user allowed buff.163.com.
 */
export function checkTask(raw: string, signedIn: string | null, buffAllowed = false): "ok" | Refusal {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not_allowed";
  }
  if (url.protocol !== "https:" || url.username || url.password) return "not_allowed";
  if (url.host === BUFF) return !BUFF_PATHS.has(url.pathname) ? "not_allowed" : buffAllowed ? "ok" : "buff_off";
  if (url.host !== STEAM) return "not_allowed";
  const path = url.pathname;
  const inventory = /^\/inventory\/(\d{17})\/730\/2$/.exec(path);
  if (inventory && ID.test(inventory[1]!)) return "ok";
  // Context 16 holds items under trade protection (2026-12-16); only the owner sees it.
  const held = /^\/inventory\/(\d{17})\/730\/16$/.exec(path);
  if (/^\/id\/[A-Za-z0-9_-]{2,64}\/?$/.test(path) && url.searchParams.get("xml") === "1") return "ok";

  // Trade history (2026-12-17): the trades that brought protected items in, which the inventory history leaves out.
  const history = /^\/profiles\/(\d{17})\/(?:inventoryhistory|tradehistory)\/?$/.exec(path);
  const market = path === "/market/actions" && ["QueryMyHistory", "QueryMyListings"].includes(url.searchParams.get("q") ?? "");
  const my = path === "/my/" || path === "/my";
  if (!history && !market && !my && !held) return "not_allowed";
  if (!signedIn) return "signed_out";
  const owner = (history ?? held)?.[1];
  if (owner && owner !== signedIn) return "other_account";
  return "ok";
}

/** The parts of a `steamLoginSecure` value: account and expiry of the JWT after `||`. */
function loginParts(value: string | null): { steamId: string; expiresAt: number | null } | null {
  const match = value?.match(/^(7656119\d{10})(?:%7C%7C|\|\|)(.*)$/);
  if (!match) return null;
  let expiresAt: number | null = null;
  try {
    const payload = match[2]!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const exp = (JSON.parse(atob(payload)) as { exp?: unknown }).exp;
    if (typeof exp === "number") expiresAt = exp * 1000;
  } catch {
    // No readable expiry: Steam decides, the answer will show a lost login.
  }
  return { steamId: match[1]!, expiresAt };
}

/** The Steam account signed in in this browser, or null when nobody is or the login ran out. */
export function signedInSteamId(value: string | null, now: number): string | null {
  const parts = loginParts(value);
  if (!parts || (parts.expiresAt !== null && parts.expiresAt <= now)) return null;
  return parts.steamId;
}

/** Ms until the login runs out; null when it cannot be read. */
export function loginMsLeft(value: string | null, now: number): number | null {
  const parts = loginParts(value);
  return parts?.expiresAt == null ? null : parts.expiresAt - now;
}

export type SteamAnswer = { status: number; url: string; text: string; retryAfterSec?: number };

/** Runs a task `checkTask` allowed. The body goes back only from the host asked, not from a login page elsewhere. */
export async function runTask(url: string): Promise<SteamAnswer> {
  const response = await fetch(url, { method: "GET", credentials: "include", cache: "no-store", redirect: "follow" });
  const final = response.url || url;
  const text = new URL(final).host === new URL(url).host ? await response.text() : "";
  const wait = Number(response.headers.get("Retry-After"));
  return Number.isFinite(wait) && wait > 0 ? { status: response.status, url: final, text, retryAfterSec: wait } : { status: response.status, url: final, text };
}

/**
 * Asks Steam to renew this browser's login, as its own pages do. Works while
 * the login still runs (measured 2026-12-11: 21.0 h to 24.5 h left); the
 * renewal token stays in the browser.
 */
export async function renewLogin(): Promise<void> {
  await fetch(`https://login.steampowered.com/jwt/refresh?redir=${encodeURIComponent("https://steamcommunity.com/my/")}`, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    redirect: "follow",
  });
}
