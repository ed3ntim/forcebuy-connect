# ForceBuy Connect

Browser extension for [ForceBuy](https://forcebuy.net). It keeps the Steam
access you gave ForceBuy fresh, so you do not have to paste a cookie again
after Steam signs you in anew. If you turn it on in ForceBuy, it does the same
for your Buff163 sign-in. Public inventories in your ForceBuy account that have
no Steam sign-in are read in your browser.

Install it from the
[Chrome Web Store](https://chromewebstore.google.com/detail/aopdpdengffimalmmfmolfceglbnecge)
(Chrome and Edge) or from
[Firefox Add-ons](https://addons.mozilla.org/firefox/addon/forcebuy-connect/).

This repository is a read-only mirror. It is generated from the ForceBuy
source on every release and holds exactly the code that goes into the store
package, so you can read what the extension does before you install it.

## What it reads

Two Steam cookies and, only after you opted in, one Buff163 cookie, through the
browser's `cookies` interface, and nothing else:

| Cookie | Site | Used for |
| --- | --- | --- |
| `steamRefresh_steam` | `login.steampowered.com` | renewal token, preferred |
| `steamLoginSecure` | `steamcommunity.com` | session, only when no renewal token can be delivered |
| `session` | `buff.163.com` | Buff163 sign-in, only after you turned it on in ForceBuy and allowed the site in this browser |

Buff163 is off by default. `buff.163.com` is an optional host: the browser asks
for it only when you click "Allow Buff163" in the popup, and nothing on
Buff163 is read before that. The sibling cookie `csrf_token` is not read.

The Steam account's purchase history
(`https://store.steampowered.com/account/history/`) is read only after you
click "Allow store purchases" in the popup. `apps/extension/src/store-page.ts`
cuts the page down in your browser: ForceBuy gets the CS2 purchases with day,
item, amount and transaction number, and nothing of other purchases, your
wallet balance, how you paid or the page itself. No cookie of the store is read.

The list of cookies lives in one file, `apps/extension/src/cookie-read.ts`, and a test
(`apps/extension/src/rules.test.ts`) fails if any other file touches
`chrome.cookies` or calls `fetch` outside the two files below.

With your Steam sign-in it also reads your CS2 inventories, inventory history,
trade history and market history from `steamcommunity.com`, and, with Buff163
on, your purchase and sale history there. ForceBuy names the address;
`checkTask` in `apps/extension/src/steam-fetch.ts` runs it only if it is on a
fixed list.

## What it does with them

- It sends them only to `https://forcebuy.net/api/ext/*`, from one file,
  `apps/extension/src/forcebuy-api.ts`.
- It never sets or removes a cookie. What it asks Steam, the Steam store and
  Buff163 for with your sign-in is made in one file,
  `apps/extension/src/steam-fetch.ts`, from a fixed list of addresses. All of it
  is a GET except one: the older rows of the purchase history, which Steam's own
  "Load More Transactions" button also asks for with a POST. It changes nothing
  in your account.
- It sends a value only after you connected the extension to your ForceBuy
  account on forcebuy.net, and only when the value changed.
- It keeps no cookie value. Local storage holds the connection, the account
  name and a hash of the last value sent.
- "Disconnect" in the popup or in ForceBuy's settings ends the connection and,
  by default, removes the access it delivered.

## Permissions

| Permission | Why |
| --- | --- |
| `cookies` | read the three cookies above (the Buff163 one only after you opted in) |
| `storage` | remember the connection |
| `alarms` | retry a delivery that failed, and check once a day whether a cookie changed unnoticed |
| host `login.steampowered.com`, `steamcommunity.com` | the sites the two cookies belong to; the public inventory comes from the second |
| host `forcebuy.net` | deliver to ForceBuy and talk to the connect page |
| optional host `buff.163.com` | requested at runtime only when you turn on Buff163, to read its one cookie |
| optional host `store.steampowered.com` | requested at runtime only when you click "Allow store purchases", to read your CS2 purchases |

## Build it yourself

Node.js 24 or newer.

```
npm install
npm test
npm run typecheck
npm run build
```

`dist/extension/chrome/` is the folder to load with "Load unpacked" in
`chrome://extensions` (developer mode), `dist/extension/forcebuy-extension-chrome.zip`
the package that goes to the store. The build refuses bundles that pull in
anything beyond these sources or grow over 50 KB of script.

## License

Copyright 2026 ed3n (https://github.com/ed3ntim)

Everything in this repository is free software under the GNU General Public
License, version 3, see `LICENSE`. ForceBuy itself is a separate program with
its own license. Questions: contact@ed3n.gallery.
