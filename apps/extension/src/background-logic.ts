import type { WatchedKind } from "./cookie-read";
import type { Browser, Delivery } from "./delivery";
import type { ExtState, LastSent } from "./state";
import type { RoundResult } from "./work";

export const DEBOUNCE_MS = 5000;
const RETRY_MINUTES = 5;
/** The work alarm: the shortest interval a user may choose (E8). */
export const WORK_MINUTES = 5;
/** The longest wait a `Retry-After` may ask for: a day-long wait would only leave the coupling idle. */
const RETRY_MAX_MINUTES = 60;

/** Minutes until the next attempt: the default, or what the server asked for, within bounds. */
export function retryDelayMinutes(retryAfterSec?: number): number {
  if (!retryAfterSec) return RETRY_MINUTES;
  return Math.min(RETRY_MAX_MINUTES, Math.max(RETRY_MINUTES, Math.ceil(retryAfterSec / 60)));
}

export type AlarmsApi = {
  create: (name: string, info: { delayInMinutes?: number; periodInMinutes?: number }) => void | Promise<void>;
  get: (name: string) => Promise<unknown>;
};

export type BackgroundDeps = {
  delivery: Delivery;
  readState: () => Promise<ExtState>;
  hasBuffPermission: () => Promise<boolean>;
  hasStorePermission: () => Promise<boolean>;
  alarms: AlarmsApi;
  /** One round of tasks for the server (work.ts). */
  workRound: () => Promise<RoundResult>;
  version: string;
  userAgent: string;
};

export function detectBrowser(userAgent: string): Browser {
  if (userAgent.includes("Edg/")) return "edge";
  if (/firefox/i.test(userAgent)) return "firefox";
  return "chrome";
}

/** What the popup and the page may learn: never the token, never a hash. */
export type StatusReply = {
  connected: boolean;
  linkId: string | null;
  account: ExtState["account"] | null;
  version: string;
  lastSent: { renew?: Omit<LastSent, "sha256">; session?: Omit<LastSent, "sha256">; buff?: Omit<LastSent, "sha256"> };
  updateNeeded: boolean;
  /** ForceBuy has Buff163 turned on for this coupling. */
  buffWanted: boolean;
  /** The browser has allowed buff.163.com. */
  buffPermission: boolean;
  /** ForceBuy counts what was paid in the in-game store (on by default). */
  storeWanted: boolean;
  /** The browser has allowed store.steampowered.com. */
  storePermission: boolean;
  lastWork: ExtState["lastWork"] | null;
};

function withoutHash(entry: LastSent | undefined): Omit<LastSent, "sha256"> | undefined {
  return entry ? { steamId: entry.steamId, at: entry.at, code: entry.code } : undefined;
}

export function createBackground(deps: BackgroundDeps) {
  const { delivery, alarms } = deps;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  /*
   * One delivery at a time. A cookie change, an alarm and "Send now" at once
   * sent the same tokens two or three times in parallel; a call that arrives
   * during a run now asks for one more pass after it instead. (#142)
   */
  let inFlight: Promise<void> | null = null;
  let again: string | null = null;

  /** Delivers and asks for a retry alarm when the chain wants one. */
  function run(reason: string): Promise<void> {
    if (inFlight) {
      again = reason;
      return inFlight;
    }
    inFlight = (async () => {
      let next: string | null = reason;
      try {
        while (next) {
          again = null;
          const result = await delivery.deliverAll(next);
          if (result.retry) await alarms.create("retry-delivery", { delayInMinutes: retryDelayMinutes(result.retryAfterSec) });
          next = again;
        }
      } finally {
        inFlight = null;
        again = null;
      }
    })();
    return inFlight;
  }

  /*
   * Rounds of work, one at a time: the alarm is fixed at 5 min and the server
   * answers "nothing due" until the user's chosen interval has passed
   * (plan section 4), so a change of that setting needs no new alarm here.
   */
  let working: Promise<RoundResult> | null = null;
  function work(): Promise<RoundResult> {
    working ??= deps.workRound().finally(() => {
      working = null;
    });
    return working;
  }

  async function ensureDailyAlarm(): Promise<void> {
    if (!(await alarms.get("daily-hello"))) await alarms.create("daily-hello", { periodInMinutes: 1440 });
    if (!(await alarms.get("work"))) await alarms.create("work", { delayInMinutes: 1, periodInMinutes: WORK_MINUTES });
  }

  /** A watched cookie got a new value: wait 5 s per kind, then deliver. The alarm covers a worker that ends first. */
  function onCookie(kind: WatchedKind): void {
    clearTimeout(timers.get(kind));
    void alarms.create("pending-change", { delayInMinutes: 1 });
    timers.set(
      kind,
      setTimeout(() => {
        timers.delete(kind);
        void run("changed");
      }, DEBOUNCE_MS),
    );
  }

  async function onAlarm(name: string): Promise<void> {
    if (name === "daily-hello") {
      await delivery.hello(deps.version);
      await run("daily");
    } else if (name === "retry-delivery") await run("retry");
    else if (name === "pending-change") await run("changed");
    else if (name === "work") await work();
  }

  async function status(): Promise<StatusReply> {
    const state = await deps.readState();
    return {
      connected: Boolean(state.token),
      linkId: state.linkId ?? null,
      account: state.account ?? null,
      version: deps.version,
      lastSent: {
        renew: withoutHash(state.lastSent?.renew),
        session: withoutHash(state.lastSent?.session),
        buff: withoutHash(state.lastSent?.buff),
      },
      updateNeeded: state.updateNeeded === true,
      buffWanted: state.buffWanted === true,
      buffPermission: await deps.hasBuffPermission(),
      storeWanted: state.storeWanted === true,
      storePermission: await deps.hasStorePermission(),
      lastWork: state.lastWork ?? null,
    };
  }

  async function handle(message: unknown): Promise<unknown> {
    const msg = (message ?? {}) as { type?: unknown; code?: unknown; tokens?: unknown };
    switch (msg.type) {
      case "pair": {
        if (typeof msg.code !== "string" || !msg.code || msg.code.length > 200) return { ok: false, error: "invalid_request" };
        const result = await delivery.pair(msg.code, detectBrowser(deps.userAgent), deps.version);
        if (result.ok && result.retry) {
          await alarms.create("retry-delivery", { delayInMinutes: retryDelayMinutes(result.retryAfterSec) });
        }
        return result.ok ? { ok: true, account: result.account } : result;
      }
      case "status":
        return status();
      case "send-now":
        // Hello first: it brings the Buff163 switch of ForceBuy, which the user may have turned on a moment ago.
        await delivery.hello(deps.version);
        await run("manual");
        return status();
      case "disconnect":
        return delivery.disconnect(msg.tokens === "keep" ? "keep" : "delete");
      default:
        return { ok: false, error: "unknown_message" };
    }
  }

  /** `runtime.onMessage` listener: answers asynchronously, hence the `true`. */
  function onMessage(message: unknown, _sender: unknown, sendResponse: (reply: unknown) => void): boolean {
    handle(message).then(sendResponse, () => sendResponse({ ok: false, error: "failed" }));
    return true;
  }

  return { onCookie, onAlarm, onMessage, handle, status, ensureDailyAlarm, work };
}
