import { inventoryUrl } from "../../../packages/shared/src/steam-id";

/**
 * The only file that asks Steam something: the public CS2 inventory, with a GET
 * and without cookies, so Steam answers what it shows everybody. Steam answers
 * the same request from ForceBuy's server mostly with 429.
 */
export type InventoryRead =
  | { pages: unknown[] }
  | { error: "inventory_private" | "steam_rate_limited" | "steam_unreachable" };

/** 2,000 items a page. More than the server takes is not read. */
const MAX_PAGES = 10;
const PAGE_GAP_MS = 2500;

type Page = { success?: number | boolean; more_items?: number; last_assetid?: string } | null;

export async function readInventory(
  steamId64: string,
  get: typeof fetch = (url, init) => fetch(url, init),
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<InventoryRead> {
  const pages: unknown[] = [];
  let start: string | undefined;
  try {
    while (pages.length < MAX_PAGES) {
      if (pages.length) await wait(PAGE_GAP_MS);
      const response = await get(inventoryUrl(steamId64, start), { method: "GET", credentials: "omit" });
      if (response.status === 403) return { error: "inventory_private" };
      if (response.status === 429) return { error: "steam_rate_limited" };
      if (!response.ok) return { error: "steam_unreachable" };
      const page = (await response.json()) as Page;
      if (!page?.success) return { error: "inventory_private" };
      pages.push(page);
      if (!page.more_items || !page.last_assetid) break;
      start = page.last_assetid;
    }
  } catch {
    return { error: "steam_unreachable" };
  }
  return { pages };
}
