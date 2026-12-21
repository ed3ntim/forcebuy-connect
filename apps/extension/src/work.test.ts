import { afterEach, describe, expect, it, vi } from "vitest";
import { checkTask, loginMsLeft, runTask, signedInSteamId } from "./steam-fetch";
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

describe("the store's purchase history", () => {
  const url = "https://store.steampowered.com/account/history/?l=english";
  const page = (id: string) =>
    `&quot;steamid&quot;:&quot;${id}&quot;<tr class="wallet_table_row" onclick="x?transid=9&appid=730"><td class="wht_date">7 Jun, 2026</td><td class="wht_items"><div class="wth_payment">Armory Pass</div></td><td class="wht_type">In-Game Purchase</td><td class="wht_total">15,19€</td></tr>`;
  const answers = (...bodies: string[]) => {
    const fetch = vi.fn(async (asked: string) => ({ url: asked, status: 200, headers: new Headers(), text: async () => (asked.includes("login.") ? "" : bodies.shift()!) }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("is one address, asked only once the user allowed the store and is signed in", () => {
    expect(checkTask(url, ME, false, true)).toBe("ok");
    expect(checkTask(url, ME, true, false)).toBe("store_off");
    expect(checkTask(url, null, false, true)).toBe("signed_out");
    for (const other of ["https://store.steampowered.com/account/", `${url}&x=1`, "https://store.steampowered.com/account/AjaxLoadMoreHistory/", "https://store.steampowered.com/cart/"]) {
      expect(checkTask(other, ME, true, true), other).toBe("not_allowed");
    }
  });

  it("goes through every older row, sends Steam only what its page gave, and passes no partial history on", async () => {
    const all = `${url}#all`;
    expect(checkTask(all, ME, false, true)).toBe("ok");
    expect(checkTask(all, ME, true, false)).toBe("store_off");
    const first = `${page(ME)}<script>g_sessionID = "tok1"; g_historyCursor = {"wallet_txnid":"77","currency":3};</script>`;
    const older = (id: string, cursor?: object) => ({ html: page(ME).replace("transid=9", `transid=${id}`), cursor });
    const stub = (...replies: object[]) => {
      const fetch = vi.fn(async (asked: string, init: { method: string; body?: URLSearchParams }) =>
        init.method === "POST"
          ? { ok: true, status: 200, json: async () => replies.shift() }
          : { url: asked, status: 200, headers: new Headers(), text: async () => first });
      vi.stubGlobal("fetch", fetch);
      return fetch;
    };
    const fetch = stub(older("8", { wallet_txnid: "66", currency: 3 }), older("7"));
    const answer = await runTask(all, ME);
    expect((JSON.parse(answer.text) as { rows: Array<{ id: string }> }).rows.map((row) => row.id)).toEqual(["9", "8", "7"]);
    expect(answer.text).not.toContain("tok1");
    const posts = fetch.mock.calls.filter(([, init]) => init.method === "POST");
    expect(posts.map(([asked]) => asked)).toEqual(Array(2).fill("https://store.steampowered.com/account/AjaxLoadMoreHistory/?l=english"));
    expect(posts.map(([, init]) => Object.fromEntries(init.body!))).toEqual([
      { sessionid: "tok1", "cursor[wallet_txnid]": "77", "cursor[currency]": "3" },
      { sessionid: "tok1", "cursor[wallet_txnid]": "66", "cursor[currency]": "3" },
    ]);

    stub(older("8", { wallet_txnid: "66" }), { success: 21 });
    expect(await runTask(all, ME)).toMatchObject({ status: 502, text: "" });
    // The newest page alone, and another account's, ask for nothing more.
    for (const [asked, me] of [[url, ME], [all, OTHER]] as const) {
      const quiet = stub();
      await runTask(asked, me);
      expect(quiet.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
    }
  });

  it("answers with the CS2 rows, not the page", async () => {
    answers(page(ME));
    const answer = await runTask(url, ME);
    expect(JSON.parse(answer.text)).toEqual({ steamId: ME, rows: [{ id: "9", date: "7 Jun, 2026", item: "Armory Pass", total: "15,19€", refunded: false }] });
  });

  it("renews the store login once, and sends nothing of a login page or another account", async () => {
    const fetch = answers("<html>login</html>", page(ME));
    expect((await runTask(url, ME)).text).toContain("Armory Pass");
    expect(fetch.mock.calls.map(([asked]) => new URL(asked).host)).toEqual(["store.steampowered.com", "login.steampowered.com", "store.steampowered.com"]);
    answers("<html>login</html>", "<html>login</html>");
    expect((await runTask(url, ME)).text).toBe("");
    answers(page(OTHER));
    expect((await runTask(url, ME)).text).toBe("");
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
    hasStorePermission: async () => false,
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
