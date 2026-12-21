import { describe, expect, it } from "vitest";
import type { StatusReply } from "./background-logic";
import { DELIVERY_CODES, TRANSIENT_DELIVERY_CODES } from "../../../packages/shared/src/extension-delivery";
import { deliveryCodeText, describeBuff, describeSession, describeWork, noticeFor } from "./popup-view";

const at = Date.parse("2026-10-23T10:00:13Z");

describe("describeSession", () => {
  it("hides an old session note while the renewal token is in use", () => {
    for (const code of ["stored", "unchanged"]) {
      expect(describeSession({ renew: { steamId: "1", at, code }, session: { steamId: "", at, code: "missing" } })).toBe(
        "Session: not needed, the renewal token is in use",
      );
    }
  });

  it("shows the session note when the token is missing or refused", () => {
    expect(describeSession({ renew: { steamId: "", at, code: "missing" }, session: { steamId: "", at, code: "missing" } })).toContain(
      "not found in this browser",
    );
    expect(describeSession({ renew: { steamId: "1", at, code: "renew_token_rejected" }, session: undefined })).toBe("Session: not sent yet");
  });
});

describe("deliveryCodeText", () => {
  it("has a sentence for every delivery code, without a dash", () => {
    for (const code of DELIVERY_CODES) {
      const text = deliveryCodeText(code);
      expect(text, code).not.toBe("");
      expect(text, code).not.toMatch(/[–—]/);
      expect(text, code).not.toBe("unexpected answer, see ForceBuy for details");
    }
  });

  it("gives the transient Steam failures one text", () => {
    expect(new Set(TRANSIENT_DELIVERY_CODES.map(deliveryCodeText)).size).toBe(1);
  });

  it("says something neutral for a word it does not know, never a success", () => {
    for (const code of ["made_up_code", "http_502"]) {
      expect(deliveryCodeText(code)).toBe("unexpected answer, see ForceBuy for details");
    }
    expect(deliveryCodeText("network")).toContain("could not be reached");
  });
});

describe("describeBuff", () => {
  const status = (over: Partial<StatusReply>): StatusReply => ({
    connected: true,
    linkId: "l1",
    account: null,
    version: "1",
    lastSent: {},
    updateNeeded: false,
    buffWanted: true,
    buffPermission: true,
    storeWanted: true,
    storePermission: true,
    lastWork: null,
    ...over,
  });

  it("says it is off, without a button, while ForceBuy has it off", () => {
    expect(describeBuff(status({ buffWanted: false, buffPermission: false }))).toEqual({
      text: "Buff163: off (turn it on in ForceBuy settings)",
      allow: false,
    });
  });

  it("offers the button when it is wanted but the browser has not allowed the site", () => {
    const line = describeBuff(status({ buffPermission: false }));
    expect(line.allow).toBe(true);
    expect(line.text).toContain("has not allowed buff.163.com");
  });

  it("says the cookie is not in this browser", () => {
    expect(describeBuff(status({ lastSent: { buff: { steamId: "", at, code: "missing" } } }))).toEqual({
      text: "Buff163: not found in this browser - sign in at buff.163.com",
      allow: false,
    });
  });

  it("says nothing was sent yet, or when it was", () => {
    expect(describeBuff(status({})).text).toBe("Buff163: not sent yet");
    const sent = describeBuff(status({ lastSent: { buff: { steamId: "", at, code: "stored" } } }));
    expect(sent.text).toMatch(/^Buff163: stored in ForceBuy \(.*\)$/);
    expect(sent.allow).toBe(false);
  });

  it("raises the consent notice for a Buff163 note too", () => {
    expect(noticeFor(status({ lastSent: { buff: { steamId: "", at, code: "consent_outdated" } } }))).toBe(
      "Open ForceBuy to confirm the new notice",
    );
  });
});

describe("describeWork", () => {
  it("names the reads and who is signed in, and hides itself while ForceBuy hands out no work", () => {
    expect(describeWork({ at, result: "done", steamId: "76561198000000001", tasks: 3 })).toMatch(
      /^Steam reads: ok, 3 reads, signed in to Steam as 76561198000000001 \(/,
    );
    expect(describeWork({ at, result: "done", steamId: null, tasks: 1 })).toContain("1 read, not signed in to Steam in this browser");
    expect(describeWork({ at, result: "not_offered", steamId: null, tasks: 0 })).toBeNull();
    expect(describeWork(null)).toBeNull();
  });
});
