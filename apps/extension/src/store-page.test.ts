import { describe, expect, it } from "vitest";
import { readStorePage } from "./store-page";

const ME = "76561198000000001";
const row = (over: { app?: string; type?: string; item?: string; total?: string; refunded?: boolean; id?: string } = {}) => `
<tr class="wallet_table_row wallet_table_row_amt_change" onclick="location.href='https://help.steampowered.com/en/wizard/HelpWithItemPurchase?transid=${over.id ?? "111222333"}&appid=${over.app ?? "730"}'">
  <td class="wht_date">7 Jun, 2026</td>
  <td class="wht_items ${over.refunded ? "wht_item_refunded" : ""}">
    <div>Counter-Strike 2</div><div class="wth_payment">
      ${over.item ?? "M4A1-S | Electrum (Battle-Scarred)"}   </div></td>
  <td class="wht_type "><div>${over.type ?? "In-Game Purchase"}</div><div class="wth_payment">Visa ending 42</div></td>
  <td class="wht_total ">${over.total ?? "0,85€"}</td>
  <td class="wht_wallet_change wallet_column">-0,85€</td><td class="wht_wallet_balance wallet_column">77,59€</td>
</tr>`;
const page = (rows: string) =>
  `<script>var g_sessionID = "secretsession";</script><div data-userinfo="{&quot;steamid&quot;:&quot;${ME}&quot;}"></div><table>${rows}</table>`;

describe("readStorePage", () => {
  it("keeps the CS2 purchase with day, item and total", () => {
    expect(readStorePage(page(row()))).toEqual({
      steamId: ME,
      rows: [{ id: "111222333", date: "7 Jun, 2026", item: "M4A1-S | Electrum (Battle-Scarred)", total: "0,85€", refunded: false }],
    });
  });

  it("leaves everything else in the browser", () => {
    const html = page(row() + row({ app: "570", item: "Dota thing" }) + row({ app: "7300", item: "Other game" }) + row({ type: "Market Transaction", item: "Secret trade" }));
    const text = JSON.stringify(readStorePage(html));
    for (const secret of ["secretsession", "Visa", "77,59", "Dota", "Other game", "Secret trade"]) expect(text).not.toContain(secret);
    expect(readStorePage(html)!.rows).toHaveLength(1);
  });

  it("marks a refund and says nothing about a login page", () => {
    expect(readStorePage(page(row({ refunded: true })))!.rows[0]!.refunded).toBe(true);
    expect(readStorePage("<html>Sign in</html>")).toBeNull();
  });
});
