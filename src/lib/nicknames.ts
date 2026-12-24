/**
 * The nicknames people give their iPhones (electron/nicknames.ts keeps them), and which name a
 * screen shows. One copy for the whole window: a change shows everywhere at once.
 */
export type Nicknames = Record<string, string>;

/** As electron/nicknames.ts NICKNAME_MAX. */
export const NICKNAME_MAX = 60;

/** As electron/nicknames.ts nicknameKey. */
function nicknameKey(udid: string): string {
  return udid.trim().replace(/-/g, '').toLowerCase();
}

export function nicknameOf(names: Nicknames, udid: string | null | undefined): string | undefined {
  if (!udid) return undefined;
  const key = nicknameKey(udid);
  return Object.prototype.hasOwnProperty.call(names, key) ? names[key] : undefined;
}

/** The iPhone's own name when a nickname is shown instead of it, for the line below; undefined when it says nothing new. */
export function nameBesideNickname(nickname: string | undefined, ownName: string | null | undefined): string | undefined {
  return nickname && ownName && ownName !== 'Unknown' && ownName !== nickname ? ownName : undefined;
}

let current: Nicknames = {};
let loaded = false;
const listeners = new Set<() => void>();

function use(names: Nicknames | null | undefined) {
  current = names ?? {};
  listeners.forEach(l => l());
}

export function currentNicknames(): Nicknames {
  return current;
}

/** Calls `listener` when a nickname changes. Reads them from the main process the first time. */
export function watchNicknames(listener: () => void): () => void {
  listeners.add(listener);
  if (!loaded) {
    loaded = true;
    // Without them the screens show the iPhones' own names; the next screen tries again.
    Promise.resolve(window.openextract?.nicknames?.get()).then(use).catch(err => {
      loaded = false;
      console.error("Couldn't read the nicknames:", err);
    });
  }
  return () => { listeners.delete(listener); };
}

/** Sets this iPhone's nickname, or takes it off when `name` is empty. */
export async function saveNickname(udid: string, name: string): Promise<void> {
  use(await window.openextract.nicknames.set(udid, name));
}
