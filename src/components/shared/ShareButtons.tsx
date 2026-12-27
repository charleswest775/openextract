import { useState } from 'react';
import { SITE_URL } from '../../lib/feedback';
import { SHARE_NETWORKS, shareLink, type ShareNetwork } from '../../lib/share';

/**
 * Facebook, WhatsApp, X and Copy link (lib/share.ts), on the card after a save that came out
 * right and on the thank-you screen. `note` is the person's own words to start the post with;
 * where the network can't take them, they're copied to paste in, and this says so.
 */
export default function ShareButtons({ note = '' }: { note?: string }) {
  const [copied, setCopied] = useState<'link' | 'note' | null>(null);

  const copy = async (text: string, what: 'link' | 'note') => {
    try {
      await window.openextract.copyText(text);
      setCopied(what);
    } catch {
      setCopied(null); // Clipboard unavailable: don't say it was copied.
    }
  };
  const share = async (network: ShareNetwork) => {
    const { url, pasteNote } = shareLink(network, note);
    // Copied first: once the browser is in front, it's ready to paste.
    if (pasteNote) await copy(note.trim(), 'note');
    else setCopied(null);
    window.openextract.openExternal(url);
  };

  return (
    <div>
      <div role="group" aria-label="Tell people about OpenExtract" className="flex flex-wrap gap-2">
        {SHARE_NETWORKS.map(n => (
          <button key={n.id} type="button" className="hearth-ghost-btn" aria-label={`Share on ${n.label}`} onClick={() => share(n.id)}>
            {n.label}
          </button>
        ))}
        <button type="button" className="hearth-ghost-btn" onClick={() => copy(SITE_URL, 'link')}>
          {copied === 'link' ? 'Link copied' : 'Copy link'}
        </button>
      </div>
      <p aria-live="polite" className={copied === 'note' ? 'text-xs text-text-secondary mt-2' : 'sr-only'}>
        {copied === 'note' ? 'Your note is copied, so you can paste it into your post.' : copied === 'link' ? 'Link copied' : ''}
      </p>
    </div>
  );
}
