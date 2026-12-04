const STEAM64_RE = /^7656119\d{10}$/;
const PROFILES_RE = /steamcommunity\.com\/profiles\/(7656119\d{10})/i;
const VANITY_RE = /steamcommunity\.com\/id\/([^/?#]+)/i;
const XML_ID_RE = /<steamID64>\s*(7656119\d{10})\s*<\/steamID64>/i;

export type SteamIdentity =
  | { kind: "steamid64"; steamId64: string }
  | { kind: "vanity"; vanity: string };

export function normalizeSteamInput(raw: string): SteamIdentity {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("empty_steam_id");
  }

  const compact = trimmed.replace(/\s+/g, "");
  if (STEAM64_RE.test(compact)) {
    return { kind: "steamid64", steamId64: compact };
  }

  const profile = compact.match(PROFILES_RE);
  if (profile?.[1]) {
    return { kind: "steamid64", steamId64: profile[1] };
  }

  const vanityFromUrl = compact.match(VANITY_RE);
  if (vanityFromUrl?.[1]) {
    return { kind: "vanity", vanity: decodeURIComponent(vanityFromUrl[1]) };
  }

  if (/^[A-Za-z0-9_-]{2,64}$/.test(trimmed)) {
    return { kind: "vanity", vanity: trimmed };
  }

  throw new Error("unrecognized_steam_id");
}

export function vanityXmlUrl(vanity: string): string {
  return `https://steamcommunity.com/id/${encodeURIComponent(vanity)}/?xml=1`;
}

export function parseSteamId64FromXml(xml: string): string {
  const match = xml.match(XML_ID_RE);
  if (!match?.[1]) {
    throw new Error("vanity_not_found");
  }
  return match[1];
}

export function profileUrl(steamId64: string): string {
  return `https://steamcommunity.com/profiles/${steamId64}`;
}

/**
 * Most items Steam hands out in one page.
 *
 * 2000 is the ceiling the endpoint accepts. Asking for more is not merely
 * capped, it answers `400` with a body of `null` - which reads like a broken
 * request rather than a too-large one, and is why every sync used to fail with
 * `inventory_fetch_failed` before it ever got as far as the privacy check.
 */
export const INVENTORY_PAGE_SIZE = 2000;

export function inventoryUrl(steamId64: string, startAssetId?: string): string {
  /*
   * Both values are encoded even though both are meant to be digits:
   * `startAssetId` is echoed back from Steam is own answer, and a value that
   * carried a "&" or a "#" would rewrite the rest of the query.
   */
  /*
   * `raw_asset_properties=1` is what makes float and pattern available at all.
   *
   * Without it the answer carries only per-class data, and float, paint seed
   * and paint index look like something only an inspect service could know -
   * which is why they were being chased through a third-party API that has
   * since closed to automated requests. Steam's own inventory page passes this
   * parameter; the values come back in a top-level `asset_properties` array,
   * for public inventories as well as connected ones.
   */
  const base = `https://steamcommunity.com/inventory/${encodeURIComponent(steamId64)}/730/2?l=english&count=${INVENTORY_PAGE_SIZE}&raw_asset_properties=1`;
  return startAssetId ? `${base}&start_assetid=${encodeURIComponent(startAssetId)}` : base;
}
