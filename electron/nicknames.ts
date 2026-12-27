/**
 * Nicknames people give their iPhones, to tell apart phones that share a name (in-app
 * report OE-364).
 *
 * Kept on this computer only, by the iPhone's ID, so every backup of one phone has it. Apart
 * from the list of recent backups: that keeps the last 20, and a phone that drops off it, or is
 * taken off it, keeps its nickname. Nothing is written into the backup or to the iPhone.
 */

export const NICKNAME_MAX = 60;

/** iPhone ID (normalised) → nickname. */
export type Nicknames = Record<string, string>;

/** IDs come with and without dashes and in either case (backup folders vs Info.plist). */
export function nicknameKey(udid: string): string {
  return udid.trim().replace(/-/g, '').toLowerCase();
}

/** One line of plain text, at most NICKNAME_MAX characters: it's also shown in the app's own dialogs. */
export function cleanNickname(value: unknown): string {
  if (typeof value !== 'string') return '';
  const line = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(line).slice(0, NICKNAME_MAX).join('').trim();
}

/** What was stored, without anything that isn't a nickname (a state file edited by hand). */
export function readNicknames(stored: unknown): Nicknames {
  const names: Nicknames = Object.create(null);
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [udid, value] of Object.entries(stored as Record<string, unknown>)) {
      const key = nicknameKey(udid);
      const name = cleanNickname(value);
      if (key && name) names[key] = name;
    }
  }
  return names;
}

/** The nicknames with this iPhone's set, or taken off when `name` is empty. */
export function withNickname(stored: unknown, udid: unknown, name: unknown): Nicknames {
  const names = readNicknames(stored);
  const key = typeof udid === 'string' ? nicknameKey(udid) : '';
  if (!key) return names;
  const clean = cleanNickname(name);
  if (clean) names[key] = clean;
  else delete names[key];
  return names;
}
