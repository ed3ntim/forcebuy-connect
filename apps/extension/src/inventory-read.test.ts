import { describe, expect, it, vi } from "vitest";
import { readInventory } from "./inventory-read";

const ID = "76561198000000001";
const answer = (status: number, body: unknown = null) => new Response(JSON.stringify(body), { status });
const noWait = async () => {};

describe("readInventory", () => {
  it("follows Steam's pages, without cookies", async () => {
    const get = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(answer(200, { success: 1, more_items: 1, last_assetid: "42" }))
      .mockResolvedValueOnce(answer(200, { success: 1 }));
    expect(await readInventory(ID, get, noWait)).toEqual({
      pages: [{ success: 1, more_items: 1, last_assetid: "42" }, { success: 1 }],
    });
    expect(String(get.mock.calls[0]![0])).toContain(`https://steamcommunity.com/inventory/${ID}/730/2?`);
    expect(String(get.mock.calls[1]![0])).toContain("start_assetid=42");
    expect(get.mock.calls[0]![1]).toEqual({ method: "GET", credentials: "omit" });
  });

  it("names what Steam said", async () => {
    const read = (response: Response) => readInventory(ID, async () => response, noWait);
    expect(await read(answer(403))).toEqual({ error: "inventory_private" });
    expect(await read(answer(429))).toEqual({ error: "steam_rate_limited" });
    expect(await read(answer(500))).toEqual({ error: "steam_unreachable" });
    expect(await read(new Response("<html>"))).toEqual({ error: "steam_unreachable" });
  });
});
