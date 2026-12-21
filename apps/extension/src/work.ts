import type { CookieRead } from "./cookie-read";
import type { ApiPath, PostResult } from "./forcebuy-api";
import { checkTask, loginMsLeft, signedInSteamId, type SteamAnswer } from "./steam-fetch";
import type { ExtState } from "./state";

/** Protocol of this extension: 2 runs tasks for the server (`/api/ext/work`). */
export const PROTO = 2;
/** The login is renewed when it has less than this left (plan section 16). */
export const RENEW_BEFORE_MS = 2 * 60 * 60 * 1000;
/** A round ends after this even while the server still has tasks; the next alarm goes on. */
export const ROUND_MAX_MS = 15 * 60 * 1000;

type Task = { id: string; url: string };
type WorkReply = { task: Task | null; more: boolean };

export type WorkDeps = {
  post: <T>(path: ApiPath, body: unknown, token?: string) => Promise<PostResult<T>>;
  readState: () => Promise<ExtState>;
  writeState: (update: Partial<ExtState>) => Promise<void>;
  readSession: () => Promise<CookieRead>;
  runTask: (url: string, signedIn: string | null) => Promise<SteamAnswer>;
  hasBuffPermission: () => Promise<boolean>;
  hasStorePermission: () => Promise<boolean>;
  renewLogin: () => Promise<void>;
  now: () => number;
};

/** `not_offered`: ForceBuy does not hand out work yet (a server before protocol 2 answers 404). */
export type RoundResult = "not_connected" | "update_required" | "not_offered" | "failed" | "done";

/** What the popup shows of the last round. */
export type LastWork = { at: number; result: RoundResult; steamId: string | null; tasks: number };

/**
 * One round of work: tell ForceBuy who is signed in to Steam here, then run
 * the tasks it hands out until it has none left. Each task is checked against
 * the fixed list in steam-fetch.ts first; a refused one is reported as such.
 * The outcome is kept for the popup.
 */
export async function workRound(deps: WorkDeps): Promise<RoundResult> {
  const state = await deps.readState();
  if (!state.token) return "not_connected";
  const seen = { steamId: null as string | null, tasks: 0 };
  const result = await round(deps, state.token, seen);
  await deps.writeState({ lastWork: { at: deps.now(), result, ...seen } });
  return result;
}

async function round(deps: WorkDeps, token: string, seen: { steamId: string | null; tasks: number }): Promise<RoundResult> {
  const login = async () => {
    const read = await deps.readSession();
    return "value" in read ? read.value : null;
  };
  let value = await login();
  const left = loginMsLeft(value, deps.now());
  if (value && left !== null && left < RENEW_BEFORE_MS) {
    // A failed renewal is no reason to skip the round: tasks without a login still run.
    await deps.renewLogin().catch(() => undefined);
    value = await login();
  }
  const steamId = signedInSteamId(value, deps.now());
  seen.steamId = steamId;

  const started = deps.now();
  while (deps.now() - started < ROUND_MAX_MS) {
    const asked = await deps.post<WorkReply>("/api/ext/work", { proto: PROTO, steamId }, token);
    if (asked.status === 426) {
      await deps.writeState({ updateNeeded: true });
      return "update_required";
    }
    if (asked.status === 404) return "not_offered";
    if (asked.status !== 200 || !asked.data) return "failed";
    const { task, more } = asked.data;
    if (!task) {
      if (more) continue;
      return "done";
    }
    const verdict = checkTask(task.url, steamId, await deps.hasBuffPermission(), await deps.hasStorePermission());
    const answer =
      verdict === "ok"
        ? // A dropped connection reads as Steam being away, so the server keeps its cursor and tries again.
          { id: task.id, ...(await deps.runTask(task.url, steamId).catch(() => ({ status: 503, url: task.url, text: "" }))) }
        : { id: task.id, refused: verdict };
    const sent = await deps.post("/api/ext/answer", answer, token);
    if (sent.status !== 200) return "failed";
    seen.tasks += 1;
  }
  return "done";
}
