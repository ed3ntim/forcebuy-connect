import { ext } from "./browser";

/**
 * The only file that touches the permissions API. `buff.163.com` and
 * `store.steampowered.com` are optional hosts: they are not in the manifest's
 * required hosts, so an installation that never allows them never has them, and
 * a required new host would switch existing installations off until the user
 * accepted it.
 */
const BUFF_ORIGINS = ["https://buff.163.com/*"];
const STORE_ORIGINS = ["https://store.steampowered.com/*"];

async function has(origins: string[]): Promise<boolean> {
  try {
    return await ext.permissions.contains({ origins });
  } catch {
    return false;
  }
}

async function request(origins: string[]): Promise<boolean> {
  try {
    return await ext.permissions.request({ origins });
  } catch {
    return false;
  }
}

/** Whether this browser has allowed access to buff.163.com. */
export const hasBuffPermission = () => has(BUFF_ORIGINS);

/** Whether this browser has allowed access to store.steampowered.com. */
export const hasStorePermission = () => has(STORE_ORIGINS);

/** Asks the user to allow the host. Only works from a user gesture, so only the popup calls these. */
export const requestBuffPermission = () => request(BUFF_ORIGINS);
export const requestStorePermission = () => request(STORE_ORIGINS);
