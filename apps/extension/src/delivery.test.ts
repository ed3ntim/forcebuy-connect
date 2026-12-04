import { describe, expect, it } from "vitest";
import { MAX_ATTEMPTS, createDelivery, type Deps } from "./delivery";
import type { InventoryRead } from "./inventory-read";
import type { ExtState } from "./state";

const ID = "76561198000000001";
const NOW = Date.parse("2026-10-22T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
/** `<id>||<jwt>` with the given audience and lifetime. */
function cookie(aud: string, expiresInMs: number, id = ID): string {
  const payload = { sub: id, aud: [aud], iat: Math.floor(NOW / 1000), exp: Math.floor((NOW + expiresInMs) / 1000) };
  return `${id}%7C%7C${b64({ alg: "none" })}.${b64(payload)}.sig`;
}
const renew = (ms = 100 * DAY) => cookie("renew", ms);
const session = (ms = 20 * 60 * 60 * 1000) => cookie("web", ms);

type Reply = { status: number; data: unknown } | Error;

function setup(opts: {
  renew?: string | null;
  session?: string | null;
  buff?: string | null;
  permission?: boolean;
  inventory?: InventoryRead;
  replies?: Reply[];
  state?: ExtState;
}) {
  let state: ExtState = { token: "tok", linkId: "l1", ...opts.state };
  const posts: Array<{ path: string; body: unknown; token?: string }> = [];
  const replies = [...(opts.replies ?? [])];
  const cookies = { renew: opts.renew === undefined ? renew() : opts.renew, session: opts.session === undefined ? null : opts.session, buff: opts.buff === undefined ? null : opts.buff };
  const read = (value: string | null) => (value ? { value } : { missing: "not_found" as const });
  const deps: Deps = {
    readRenewToken: async () => read(cookies.renew),
    readSession: async () => read(cookies.session),
    readBuffSession: async () => read(cookies.buff),
    readInventory: async () => opts.inventory ?? { pages: [{ success: 1 }] },
    hasBuffPermission: async () => opts.permission ?? true,
    post: (async (path: string, body: unknown, token?: string) => {
      posts.push({ path, body, token });
      const next = replies.shift() ?? { status: 200, data: { result: "stored" } };
      if (next instanceof Error) throw next;
      return next;
    }) as Deps["post"],
    readState: async () => structuredClone(state),
    writeState: async (patch) => {
      state = { ...state, ...structuredClone(patch) };
    },
    clearState: async () => {
      state = {};
    },
    now: () => NOW,
    sha256Hex: async (value) => `h${[...value].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 1000000007, 7)}`,
  };
  return { delivery: createDelivery(deps), posts, cookies, getState: () => state };
}

const ok = { status: 200, data: { result: "stored" } };
const err = (status: number, error: string) => ({ status, data: { error } });

describe("deliver", () => {
  it("sends an unchanged value only once", async () => {
    const t = setup({});
    await t.delivery.deliverAll("a");
    await t.delivery.deliverAll("b");
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]).toMatchObject({ path: "/api/ext/steam-renew", token: "tok" });
    expect(t.getState().lastSent?.renew).toMatchObject({ steamId: ID, code: "stored" });
  });

  it("sends again when the value changed", async () => {
    const t = setup({});
    await t.delivery.deliverAll("a");
    t.cookies.renew = renew(120 * DAY);
    await t.delivery.deliverAll("b");
    expect(t.posts).toHaveLength(2);
  });

  it("sends again after a failed attempt with the same value", async () => {
    const t = setup({ replies: [err(400, "renew_session_invalid"), ok] });
    await t.delivery.deliver("renew", "a");
    expect(t.getState().lastSent?.renew?.sha256).toBe("");
    await t.delivery.deliver("renew", "b");
    expect(t.posts).toHaveLength(2);
    expect(t.getState().lastSent?.renew?.sha256).not.toBe("");
  });

  it("does not send an expired, soon expiring or foreign token", async () => {
    for (const value of [renew(-DAY), renew(DAY), cookie("web", 100 * DAY), "garbage"]) {
      const t = setup({ renew: value, session: null });
      await t.delivery.deliver("renew", "a");
      expect(t.posts).toHaveLength(0);
    }
  });

  it("does not send a session with less than 2 hours left", async () => {
    const t = setup({ renew: null, session: session(60 * 60 * 1000) });
    await t.delivery.deliverAll("a");
    expect(t.posts).toHaveLength(0);
    expect(t.getState().lastSent?.session?.code).toBe("session_expires_soon");
  });

  it("falls back to the session when no renewal token is in the browser", async () => {
    const t = setup({ renew: null, session: session() });
    await t.delivery.deliverAll("a");
    expect(t.posts.map((post) => post.path)).toEqual(["/api/ext/steam-session"]);
  });

  it("falls back to the session when the server rejects the token", async () => {
    const t = setup({ session: session(), replies: [err(400, "renew_token_rejected"), ok] });
    await t.delivery.deliverAll("a");
    expect(t.posts.map((post) => post.path)).toEqual(["/api/ext/steam-renew", "/api/ext/steam-session"]);
  });

  it("falls back to the session when the local check refuses the token", async () => {
    const t = setup({ renew: renew(DAY), session: session() });
    await t.delivery.deliverAll("a");
    expect(t.posts.map((post) => post.path)).toEqual(["/api/ext/steam-session"]);
  });

  it("skips the session when the renewal token was stored", async () => {
    const t = setup({ session: session() });
    await t.delivery.deliverAll("a");
    expect(t.posts.map((post) => post.path)).toEqual(["/api/ext/steam-renew"]);
  });

  it("clears the state on a revoked coupling", async () => {
    const t = setup({ replies: [err(401, "ext_token_revoked")] });
    expect(await t.delivery.deliverAll("a")).toEqual({ retry: false, disconnected: true });
    expect(t.getState()).toEqual({});
  });

  it("asks for a retry on busy, 429, 503 and network errors", async () => {
    for (const reply of [err(409, "busy"), err(429, "ext_rate_limited"), err(503, "credentials_unavailable"), new Error("offline")]) {
      const t = setup({ replies: [reply] });
      expect(await t.delivery.deliverAll("a")).toEqual({ retry: true });
      expect(t.getState().retries).toBe(1);
    }
  });

  it("retries a transient Steam failure (503) and passes on the Retry-After", async () => {
    const t = setup({ replies: [{ status: 503, data: { error: "renew_unreachable" }, retryAfterSec: 900 } as Reply] });
    expect(await t.delivery.deliverAll("a")).toEqual({ retry: true, retryAfterSec: 900 });
    expect(t.getState().lastSent?.renew?.code).toBe("renew_unreachable");
    expect(t.getState().retries).toBe(1);
  });

  it("gives up after 6 attempts and starts over later", async () => {
    const t = setup({ replies: Array.from({ length: 12 }, () => err(409, "busy")) });
    for (let i = 1; i < MAX_ATTEMPTS; i++) expect(await t.delivery.deliverAll("r")).toEqual({ retry: true });
    expect(await t.delivery.deliverAll("r")).toEqual({ retry: false });
    expect(t.getState().retries).toBe(0);
    expect(MAX_ATTEMPTS).toBe(6);
  });

  it("resets the counter on success", async () => {
    const t = setup({ replies: [err(409, "busy"), ok] });
    await t.delivery.deliverAll("a");
    expect(t.getState().retries).toBe(1);
    await t.delivery.deliverAll("b");
    expect(t.getState().retries).toBe(0);
  });

  it("does not retry consent_outdated and keeps the code", async () => {
    const t = setup({ session: session(), replies: [err(409, "consent_outdated")] });
    expect(await t.delivery.deliverAll("a")).toEqual({ retry: false });
    expect(t.posts).toHaveLength(1);
    expect(t.getState().lastSent?.renew?.code).toBe("consent_outdated");
  });

  it("sends nothing without a coupling", async () => {
    const t = setup({ state: { token: undefined } });
    await t.delivery.deliverAll("a");
    expect(t.posts).toHaveLength(0);
  });

  it("never keeps the cookie value in the state", async () => {
    const r = renew();
    const s = session();
    const t = setup({ renew: r, session: s, replies: [err(400, "renew_token_rejected"), ok] });
    await t.delivery.deliverAll("a");
    const text = JSON.stringify(t.getState());
    for (const value of [r, s, decodeURIComponent(r), decodeURIComponent(s)]) expect(text).not.toContain(value);
  });
});

describe("pair, hello, disconnect", () => {
  const paired = { status: 200, data: { linkId: "l9", token: "t9", account: { steamId64: ID, personaName: "Pat" }, minVersion: "0.25.0" } };

  it("stores the coupling, cuts the one it replaces, then delivers", async () => {
    const t = setup({ state: { lastSent: { renew: { steamId: ID, sha256: "x", at: 1, code: "stored" } } }, replies: [paired, { status: 200, data: { ok: true } }, ok] });
    const result = await t.delivery.pair("code", "edge", "0.25.0");
    expect(result).toMatchObject({ ok: true, account: { personaName: "Pat" } });
    expect(t.posts[0]).toMatchObject({ path: "/api/ext/pair", body: { code: "code", browser: "edge", extVersion: "0.25.0", proto: 1 } });
    expect(t.posts[0]!.token).toBeUndefined();
    expect(t.posts[1]).toMatchObject({ path: "/api/ext/disconnect", body: { tokens: "keep" }, token: "tok" });
    expect(t.posts[2]).toMatchObject({ path: "/api/ext/steam-renew", token: "t9" });
    expect(t.getState()).toMatchObject({ token: "t9", linkId: "l9" });
  });

  it("reports a bad code and stores nothing new", async () => {
    const t = setup({ state: { token: undefined }, replies: [err(400, "pair_code_invalid")] });
    expect(await t.delivery.pair("x", "chrome", "1")).toEqual({ ok: false, error: "pair_code_invalid" });
    expect(t.getState().token).toBeUndefined();
  });

  it("hello: 401 clears, 426 flags an update", async () => {
    const a = setup({ replies: [err(401, "ext_token_revoked")] });
    await a.delivery.hello("1");
    expect(a.getState()).toEqual({});
    const b = setup({ replies: [err(426, "ext_update_required")] });
    await b.delivery.hello("1");
    expect(b.getState().updateNeeded).toBe(true);
  });

  it("disconnect clears locally even when the server is unreachable", async () => {
    const t = setup({ replies: [new Error("offline")] });
    expect(await t.delivery.disconnect("delete")).toEqual({ ok: true, serverReached: false });
    expect(t.getState()).toEqual({});
    expect(t.posts[0]).toMatchObject({ path: "/api/ext/disconnect", body: { tokens: "delete" } });
  });
});

describe("the Buff163 cookie", () => {
  const BUFF = "1-abcDEF123_xyz";
  const buffPosts = (t: ReturnType<typeof setup>) => t.posts.filter((post) => post.path === "/api/ext/buff-session");

  it("is sent after Steam, on its own, with the bare value", async () => {
    const t = setup({ buff: BUFF, state: { buffWanted: true } });
    await t.delivery.deliverAll("a");
    expect(t.posts.map((post) => post.path)).toEqual(["/api/ext/steam-renew", "/api/ext/buff-session"]);
    expect(t.posts[1]).toMatchObject({ body: { value: BUFF }, token: "tok" });
    expect(t.getState().lastSent?.buff).toMatchObject({ code: "stored", steamId: "" });
    // The same value is not sent twice.
    await t.delivery.deliverAll("b");
    expect(buffPosts(t)).toHaveLength(1);
  });

  it("is sent even when no Steam cookie is in the browser", async () => {
    const t = setup({ renew: null, session: null, buff: BUFF, state: { buffWanted: true } });
    await t.delivery.deliverAll("a");
    expect(t.posts.map((post) => post.path)).toEqual(["/api/ext/buff-session"]);
  });

  it("is not read or sent while ForceBuy has it off or the browser has not allowed the host", async () => {
    for (const setupOpts of [{ state: { buffWanted: false } }, { state: {} }, { permission: false, state: { buffWanted: true } }]) {
      const t = setup({ buff: BUFF, ...setupOpts });
      await t.delivery.deliverAll("a");
      expect(buffPosts(t)).toHaveLength(0);
      expect(t.getState().lastSent?.buff).toBeUndefined();
    }
  });

  it("notes a missing cookie without sending", async () => {
    const t = setup({ buff: null, state: { buffWanted: true } });
    await t.delivery.deliverAll("a");
    expect(buffPosts(t)).toHaveLength(0);
    expect(t.getState().lastSent?.buff?.code).toBe("missing");
  });

  it("refuses locally what is not the bare value of one cookie", async () => {
    for (const value of ["session=abc", "a; b", "a b", "x".repeat(4097)]) {
      const t = setup({ buff: value, state: { buffWanted: true } });
      await t.delivery.deliverAll("a");
      expect(buffPosts(t)).toHaveLength(0);
      expect(t.getState().lastSent?.buff?.code).toBe("buff_cookie_invalid");
    }
  });

  it("does not let a Steam failure stop it, nor a Buff failure stop Steam", async () => {
    const a = setup({ buff: BUFF, replies: [err(409, "busy"), ok], state: { buffWanted: true } });
    expect(await a.delivery.deliverAll("a")).toEqual({ retry: true });
    expect(a.getState().lastSent?.buff?.code).toBe("stored");

    const b = setup({ buff: BUFF, replies: [ok, err(409, "busy")], state: { buffWanted: true } });
    expect(await b.delivery.deliverAll("a")).toEqual({ retry: true });
    expect(b.getState().lastSent?.renew?.code).toBe("stored");
    expect(b.getState().retries).toBe(1);
  });

  it("asks for a retry when Buff says busy or is unreachable", async () => {
    for (const reply of [err(409, "busy"), new Error("offline")]) {
      const t = setup({ renew: null, buff: BUFF, replies: [reply], state: { buffWanted: true } });
      expect(await t.delivery.deliverAll("a")).toEqual({ retry: true });
    }
  });

  it("stops asking when ForceBuy says it is not turned on, and delivers anew once it is", async () => {
    const t = setup({ renew: null, buff: BUFF, replies: [ok, err(409, "buff_not_enabled"), ok], state: { buffWanted: true } });
    await t.delivery.deliverAll("a");
    expect(t.getState().lastSent?.buff?.sha256).not.toBe("");
    // Changed cookie: sent again, and refused as switched off.
    t.cookies.buff = BUFF + "2";
    expect(await t.delivery.deliverAll("b")).toEqual({ retry: false });
    expect(t.getState()).toMatchObject({ buffWanted: false, lastSent: { buff: { code: "buff_not_enabled", sha256: "" } } });
    // No more attempts while it is off.
    await t.delivery.deliverAll("c");
    expect(buffPosts(t)).toHaveLength(2);
    // Turned on again: the hash is gone, so the same cookie goes out again.
    await t.delivery.deliver("buff", "d");
    expect(buffPosts(t)).toHaveLength(3);
  });

  it("does not retry consent_outdated and keeps the code", async () => {
    const t = setup({ renew: null, buff: BUFF, replies: [err(409, "consent_outdated")], state: { buffWanted: true } });
    expect(await t.delivery.deliverAll("a")).toEqual({ retry: false });
    expect(t.getState().lastSent?.buff?.code).toBe("consent_outdated");
  });

  it("does not retry a login Buff refused, but sends a changed cookie", async () => {
    const t = setup({ renew: null, buff: BUFF, replies: [err(400, "buff_login_required"), ok], state: { buffWanted: true } });
    expect(await t.delivery.deliverAll("a")).toEqual({ retry: false });
    expect(t.getState().lastSent?.buff?.code).toBe("buff_login_required");
    t.cookies.buff = BUFF + "2";
    await t.delivery.deliverAll("b");
    expect(t.getState().lastSent?.buff?.code).toBe("stored");
  });

  it("clears the state on a revoked coupling", async () => {
    const t = setup({ renew: null, buff: BUFF, replies: [err(401, "ext_token_revoked")], state: { buffWanted: true } });
    expect(await t.delivery.deliverAll("a")).toEqual({ retry: false, disconnected: true });
    expect(t.getState()).toEqual({});
  });

  it("learns the switch from hello, and forgets the delivery when it is off", async () => {
    const t = setup({
      buff: BUFF,
      replies: [{ status: 200, data: { ok: true, buff: true } }, ok, { status: 200, data: { ok: true, buff: false } }],
    });
    await t.delivery.hello("1");
    expect(t.getState().buffWanted).toBe(true);
    await t.delivery.deliver("buff", "a");
    expect(t.getState().lastSent?.buff?.sha256).not.toBe("");
    await t.delivery.hello("1");
    expect(t.getState().buffWanted).toBe(false);
    expect(t.getState().lastSent?.buff).toBeUndefined();
  });

  it("never keeps the cookie value in the state", async () => {
    const t = setup({ buff: BUFF, state: { buffWanted: true } });
    await t.delivery.deliverAll("a");
    expect(JSON.stringify(t.getState())).not.toContain(BUFF);
  });
});

describe("public inventories", () => {
  const OTHER = "76561198000000002";
  const state: ExtState = { token: "tok", linkId: "l1", inventories: [ID] };
  const noLogin = { renew: null, session: null };
  const sent = (t: ReturnType<typeof setup>) => t.posts.filter((entry) => entry.path === "/api/ext/inventory");

  it("are read in this browser and sent as Steam answered", async () => {
    const t = setup({ state, ...noLogin });
    await t.delivery.deliverAll("daily");
    expect(sent(t)).toEqual([{ path: "/api/ext/inventory", body: { steamId64: ID, pages: [{ success: 1 }] }, token: "tok" }]);
    expect(t.getState().lastSent?.inventory).toEqual({ steamId: ID, sha256: "", at: NOW, code: "stored" });
  });

  it("are left to the server when the login for them just arrived", async () => {
    const t = setup({ state });
    await t.delivery.deliverAll("daily");
    expect(sent(t)).toEqual([]);
    const changed = setup({ state, ...noLogin });
    await changed.delivery.deliverAll("changed");
    expect(sent(changed)).toEqual([]);
  });

  it("wait an hour when Steam asks this browser to slow down; the retry reads only what is missing", async () => {
    const t = setup({ state: { ...state, inventories: [ID, OTHER] }, ...noLogin, inventory: { error: "steam_rate_limited" } });
    expect(await t.delivery.deliverAll("daily")).toEqual({ retry: true, retryAfterSec: 3600 });
    expect(t.getState().unread).toEqual([ID, OTHER]);
    const later = setup({ state: { ...state, inventories: [ID, OTHER], unread: [OTHER] }, ...noLogin });
    await later.delivery.deliverAll("retry");
    expect(sent(later).map((entry) => entry.body)).toEqual([{ steamId64: OTHER, pages: [{ success: 1 }] }]);
  });

  it("are given up on when they are private", async () => {
    const t = setup({ state, ...noLogin, inventory: { error: "inventory_private" } });
    expect(await t.delivery.deliverAll("daily")).toEqual({ retry: false });
  });
});
