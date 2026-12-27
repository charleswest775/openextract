import { SITE_URL } from './feedback';

/**
 * Telling people about OpenExtract, another way to say thanks (components/shared/ShareButtons.tsx).
 *
 * The app posts nothing itself and needs no account: each button opens the network's own post
 * window in the browser with the link filled in, and the person writes and posts it there. The
 * only words ever filled in are their own thank-you note, when they choose it, and never
 * anything about what they saved. The link is the plain site address, the same for everyone.
 *
 * Instagram isn't here because it has no post window to open from a computer: other apps can
 * only hand it a photo or video, on a phone.
 */
export const SHARE_NETWORKS = [
  { id: 'facebook', label: 'Facebook' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'x', label: 'X' },
  { id: 'reddit', label: 'Reddit' },
] as const;
export type ShareNetwork = (typeof SHARE_NETWORKS)[number]['id'];

/** Windows cuts off links a little over this long, so a note that doesn't fit is pasted in instead. */
const LONGEST_LINK = 2000;

/** Query values as %20-style text: WhatsApp can show a "+" as a plus sign. */
function link(base: string, params: Record<string, string>): string {
  return `${base}?${new URLSearchParams(params).toString().replace(/\+/g, '%20')}`;
}

/**
 * Where a share button goes. `pasteNote` is true when there's a note the link can't carry
 * (Facebook takes only an address, a Reddit link post only that and a title; a long note
 * doesn't fit), so it has to be pasted in.
 */
export function shareLink(network: ShareNetwork, note = ''): { url: string; pasteNote: boolean } {
  const words = note.trim();
  if (network === 'facebook') {
    return { url: link('https://www.facebook.com/sharer/sharer.php', { u: SITE_URL }), pasteNote: words !== '' };
  }
  if (network === 'reddit') {
    return { url: link('https://www.reddit.com/submit', { url: SITE_URL }), pasteNote: words !== '' };
  }
  // Not the shorter wa.me: its redirect turns every emoji into "\uFFFD" (seen 2026-12-27).
  const withWords = (text: string) => (network === 'whatsapp'
    ? link('https://api.whatsapp.com/send', { text: text ? `${text}\n\n${SITE_URL}` : SITE_URL })
    : link('https://x.com/intent/tweet', text ? { text, url: SITE_URL } : { url: SITE_URL }));
  const url = withWords(words);
  return url.length > LONGEST_LINK ? { url: withWords(''), pasteNote: true } : { url, pasteNote: false };
}
