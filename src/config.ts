import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as webpush from "web-push";

export type Device = {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: number;
  push?: webpush.PushSubscription;
};

export type State = {
  away: boolean;
  /** Turn away on when the screen locks. Missing means on. */
  autoAway?: boolean;
  /** Away was turned on by a lock, so an unlock may turn it off again. */
  awayFromLock?: boolean;
  /** Keep the Mac awake with the lid closed while Away. Needs `off-desk lid on`. */
  lidAwake?: boolean;
  /** Sessions the user archived. They stay hidden while idle. */
  archived?: string[];
  vapid: { publicKey: string; privateKey: string };
  devices: Device[];
};

export const home = process.env.OFF_DESK_HOME ?? join(homedir(), ".off-desk");
export const hookPort = Number(process.env.OFF_DESK_HOOK_PORT ?? 4780);
export const webPort = Number(process.env.OFF_DESK_WEB_PORT ?? 4781);
export const hookUrl = `http://127.0.0.1:${hookPort}`;

const file = join(home, "state.json");

export function loadState(): State {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const state: State = { away: false, vapid: webpush.generateVAPIDKeys(), devices: [] };
  saveState(state);
  return state;
}

export function saveState(state: State) {
  writeFileSync(file + ".tmp", JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(file + ".tmp", file);
}
