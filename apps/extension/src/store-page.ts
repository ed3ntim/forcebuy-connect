/**
 * Cuts Steam's purchase history down to the CS2 purchases, here in the browser.
 * Other games, market rows, the wallet balance, how something was paid and the
 * page's session id stay here. No DOMParser: a service worker has none.
 */
export type StoreRow = { id: string; date: string; item: string; total: string; refunded: boolean };
export type StorePage = { steamId: string; rows: StoreRow[] };

const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/** The content of the cell with this class, or "". */
function cell(row: string, name: string): string {
  return row.match(new RegExp(`<td[^>]*class="[^"]*\\b${name}\\b[^"]*"[^>]*>([\\s\\S]*?)</td>`))?.[1] ?? "";
}

/** Where Steam goes on with older rows, and the page's form token; null on the last page. Both go back to Steam only. */
export function olderRows(html: string): { cursor: Record<string, unknown>; sessionId: string } | null {
  const sessionId = html.match(/g_sessionID\s*=\s*"([^"]+)"/)?.[1];
  const raw = html.match(/g_historyCursor\s*=\s*(\{[^;]*\});/)?.[1];
  return sessionId && raw ? { cursor: JSON.parse(raw) as Record<string, unknown>, sessionId } : null;
}

/** The account the page belongs to and its CS2 purchases; null when it is no history page (the login page). */
export function readStorePage(html: string): StorePage | null {
  const steamId = html.match(/(?:"|&quot;)steamid(?:"|&quot;):(?:"|&quot;)(7656119\d{10})(?:"|&quot;)/)?.[1];
  if (!steamId || !html.includes("wallet_table_row")) return null;
  return { steamId, rows: readStoreRows(html) };
}

/** The CS2 purchases among the rows of a page or of the older rows Steam adds to it. */
export function readStoreRows(html: string): StoreRow[] {
  const rows: StoreRow[] = [];
  for (const row of html.split(/(?=<tr\b)/)) {
    const head = row.match(/^<tr\b[^>]*>/)?.[0];
    if (!head || !/\bwallet_table_row\b/.test(head)) continue;
    const id = head.match(/[?&;]transid=(\d+)/)?.[1];
    if (!id || !/[?&;]appid=730\b/.test(head) || !/In-Game Purchase/i.test(cell(row, "wht_type"))) continue;
    const items = [...cell(row, "wht_items").matchAll(/<div[^>]*\bwth_payment\b[^>]*>([\s\S]*?)<\/div>/g)];
    // Several items under one total cannot be told apart.
    if (items.length !== 1) continue;
    const total = cell(row, "wht_total");
    rows.push({ id, date: plain(cell(row, "wht_date")), item: plain(items[0]![1]!), total: plain(total), refunded: /\bwht_(?:item_)?refunded\b/.test(row) });
  }
  return rows;
}
