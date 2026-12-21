// Service worker (Chrome/Edge) / event page (Firefox). Listeners are registered synchronously at load.
import { ext } from "./browser";
import { createBackground } from "./background-logic";
import { hasBuffPermission, hasStorePermission } from "./buff-permission";
import { onWatchedCookie, readBuffSession, readRenewToken, readSession } from "./cookie-read";
import { createDelivery } from "./delivery";
import { post } from "./forcebuy-api";
import { sha256Hex } from "./hash";
import { clearState, readState, writeState } from "./state";
import { renewLogin, runTask } from "./steam-fetch";
import { workRound } from "./work";

const manifest = ext.runtime.getManifest();
const delivery = createDelivery({
  readRenewToken,
  readSession,
  readBuffSession,
  hasBuffPermission,
  post,
  readState,
  writeState,
  clearState,
  now: () => Date.now(),
  sha256Hex,
});
const background = createBackground({
  delivery,
  readState,
  hasBuffPermission,
  hasStorePermission,
  workRound: () => workRound({ post, readState, writeState, readSession, runTask, renewLogin, hasBuffPermission, hasStorePermission, now: () => Date.now() }),
  alarms: {
    create: (name, info) => ext.alarms.create(name, info as chrome.alarms.AlarmCreateInfo),
    get: (name) => ext.alarms.get(name),
  },
  version: manifest.version_name ?? manifest.version,
  userAgent: navigator.userAgent,
});

onWatchedCookie(background.onCookie);
ext.alarms.onAlarm.addListener((alarm) => void background.onAlarm(alarm.name));
ext.runtime.onInstalled.addListener(() => void background.ensureDailyAlarm());
ext.runtime.onStartup.addListener(() => void background.ensureDailyAlarm());
ext.runtime.onMessage.addListener(background.onMessage);
