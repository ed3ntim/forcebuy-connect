import { describe, expect, it, vi } from "vitest";
import { checkTask, loginMsLeft, signedInSteamId } from "./steam-fetch";
import { PROTO, RENEW_BEFORE_MS, workRound, type WorkDeps } from "./work";

const ME = "76561198000000001";
const OTHER = "76561198000000002";
const NOW = 1_800_000_000_000;
const b64 = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const login = (id: string, expMs: number) => `${id}%7C%7C${b64({ alg: "x" })}.${b64({ exp: Math.floor(expMs / 1000) })}.sig`;

describe("checkTask", () => {
  it("runs the fixed list and nothing else", () => {
    const ok = [
      `https://steamcommunity.com/inventory/${OTHER}/730/2?l=english&count=2000`,
      `https://steamcommunity.com/profiles/${ME}/inventoryhistory/?ajax=1&l=english`,
      "https://steamcommunity.com/market/actions?q=QueryMyHistory&qp=%5B0%2C50%5D",
      "https://steamcommunity.com/market/actions?q=QueryMyListings&qp=%5B0%2C50%5D",
      "https://steamcommunity.com/my/",
      "https://steamcommunity.com/id/some_name/?xml=1",
    ];
    for (const url of ok) expect(checkTask(url, ME), url).toBe("ok");
    const refused = [
      "http://steamcommunity.com/my/",
      "https://steamcommunity.com.evil.example/my/",
      "https://store.steampowered.com/account/",
      "https://steamcommunity.com/market/actions?q=RemoveListing",
      "https://steamcommunity.com/tradeoffer/new/",
      `https://steamcommunity.com/inventory/${ME}/440/2`,
      "https://steamcommunity.com/id/some_name/",
      "not a url",
    ];
    for (const url of refused) expect(checkTask(url, ME), url).toBe("not_allowed");
  });

  it("reads history and market only for the account signed in here", () => {
    expect(checkTask(`https://steamcommunity.com/profiles/${OTHER}/inventoryhistory/`, ME)).toBe("other_account");
    expect(checkTask("https://steamcommunity.com/market/actions?q=QueryMyHistory", null)).toBe("signed_out");
    expect(checkTask(`https://steamcommunity.com/inventory/${OTHER}/730/2`, null)).toBe("ok");
    // Trade-protected items: the signed-in account's own inventory only.
    expect(checkTask(`https://steamcommunity.com/inventory/${ME}/730/16`, ME)).toBe("ok");
    expect(checkTask(`https://steamcommunity.com/inventory/${OTHER}/730/16`, ME)).toBe("other_account");
    expect(checkTask(`https://steamcommunity.com/inventory/${ME}/730/16`, null)).toBe("signed_out");
    expect(checkTask(`https://steamcommunity.com/profiles/${ME}/tradehistory/?l=english&after_time=1&after_trade=2`, ME)).toBe("ok");
    expect(checkTask(`https://steamcommunity.com/profiles/${OTHER}/tradehistory/`, ME)).toBe("other_account");
    expect(checkTask(`https://steamcommunity.com/profiles/${ME}/tradehistory/`, null)).toBe("signed_out");
    expect(checkTask(`https://steamcommunity.com/inventory/${ME}/730/3`, ME)).toBe("not_allowed");
  });

  it("reads Buff163's login check and order history only once the user allowed buff.163.com", () => {
    const ok = [
      "https://buff.163.com/account/api/user/info",
      "https://buff.163.com/api/market/buy_order/history?game=csgo&page_num=1&page_size=50",
      "https://buff.163.com/api/market/sell_order/history?game=csgo&page_num=2&page_size=50",
    ];
    for (const url of ok) {
      expect(checkTask(url, null, true), url).toBe("ok");
      expect(checkTask(url, ME, false), url).toBe("buff_off");
    }
    for (const url of [
      "https://buff.163.com/api/market/goods?game=csgo",
      "https://buff.163.com/api/market/goods/buy",
      "http://buff.163.com/account/api/user/info",
      "https://buff.163.com.evil.example/account/api/user/info",
    ]) {
      expect(checkTask(url, ME, true), url).toBe("not_allowed");
    }
  });
});

describe("the login cookie", () => {
  it("names the account until the login runs out", () => {
    expect(signedInSteamId(login(ME, NOW + 1000), NOW)).toBe(ME);
    expect(signedInSteamId(login(ME, NOW - 1000), NOW)).toBeNull();
    expect(signedInSteamId(null, NOW)).toBeNull();
    expect(loginMsLeft(login(ME, NOW + 5000), NOW)).toBe(5000);
  });
});

function deps(replies: Array<{ task: { id: string; url: string } | null; more: boolean }>, cookie: string | null) {
  const post = vi.fn(async (path: string) => {
    if (path === "/api/ext/work") return { status: 200, data: replies.shift() ?? { task: null, more: false } };
    return { status: 200, data: { ok: true } };
  });
  const d: WorkDeps = {
    post: post as unknown as WorkDeps["post"],
    readState: async () => ({ token: "tok" }),
    writeState: vi.fn(async () => undefined),
    readSession: async () => (cookie ? { value: cookie } : { missing: "not_found" as const }),
    runTask: vi.fn(async (url: string) => ({ status: 200, url, text: "{}" })),
    hasBuffPermission: async () => false,
    renewLogin: vi.fn(async () => undefined),
    now: () => NOW,
  };
  return { d, post };
}

describe("workRound", () => {
  it("reports who is signed in, runs the allowed tasks and refuses the rest", async () => {
    const history = `https://steamcommunity.com/profiles/${ME}/inventoryhistory/`;
    const { d, post } = deps(
      [
        { task: { id: "t1", url: history }, more: true },
        { task: { id: "t2", url: "https://steamcommunity.com/tradeoffer/new/" }, more: true },
        { task: null, more: true },
      ],
      login(ME, NOW + 10 * RENEW_BEFORE_MS),
    );
    expect(await workRound(d)).toBe("done");
    expect(post).toHaveBeenCalledWith("/api/ext/work", { proto: PROTO, steamId: ME }, "tok");
    expect(post).toHaveBeenCalledWith("/api/ext/answer", { id: "t1", status: 200, url: history, text: "{}" }, "tok");
    expect(post).toHaveBeenCalledWith("/api/ext/answer", { id: "t2", refused: "not_allowed" }, "tok");
    expect(d.runTask).toHaveBeenCalledOnce();
    expect(d.renewLogin).not.toHaveBeenCalled();
    expect(d.writeState).toHaveBeenCalledWith({ lastWork: { at: NOW, result: "done", steamId: ME, tasks: 2 } });
  });

  it("stays quiet against a ForceBuy that hands out no work yet", async () => {
    const { d, post } = deps([], null);
    post.mockImplementation(async () => ({ status: 404, data: undefined }) as never);
    expect(await workRound(d)).toBe("not_offered");
  });

  it("renews a login that runs out soon before it asks for work", async () => {
    const { d } = deps([], login(ME, NOW + RENEW_BEFORE_MS - 1));
    await workRound(d);
    expect(d.renewLogin).toHaveBeenCalledOnce();
  });

  it("renews a login that ran out a day ago (measured 2026-12-13)", async () => {
    const { d } = deps([], login(ME, NOW - 29 * 60 * 60 * 1000));
    await workRound(d);
    expect(d.renewLogin).toHaveBeenCalledOnce();
  });

  it("answers a failed fetch as Steam being away", async () => {
    const url = `https://steamcommunity.com/inventory/${ME}/730/2`;
    const { d, post } = deps([{ task: { id: "t1", url }, more: false }], null);
    d.runTask = vi.fn(async () => {
      throw new TypeError("network");
    });
    await workRound(d);
    expect(post).toHaveBeenCalledWith("/api/ext/answer", { id: "t1", status: 503, url, text: "" }, "tok");
  });

  it("stops for an update and without a coupling", async () => {
    const { d, post } = deps([], null);
    post.mockResolvedValueOnce({ status: 426, data: null } as never);
    expect(await workRound(d)).toBe("update_required");
    expect(d.writeState).toHaveBeenCalledWith({ updateNeeded: true });
    expect(await workRound({ ...d, readState: async () => ({}) })).toBe("not_connected");
  });
});
