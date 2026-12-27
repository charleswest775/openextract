import { useState } from 'react';
import { Check, Link } from 'lucide-react';
import { SITE_URL } from '../../lib/feedback';
import { SHARE_NETWORKS, shareLink, type ShareNetwork } from '../../lib/share';

/**
 * Each network's own logo in its own colour, because that's what people look for on a share
 * button. They're only for sharing there: the app's WhatsApp screen keeps its plain speech
 * bubbles (Icons.tsx). Shapes from Simple Icons (CC0). `onDisc`: a white mark on a coloured
 * disc; the other two are discs already, with the mark cut out of them.
 */
const LOGOS: Record<ShareNetwork, { color: string; onDisc?: number; path: string }> = {
  facebook: {
    color: '#0866FF',
    path: 'M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z',
  },
  whatsapp: {
    color: '#25D366',
    onDisc: 24,
    path: 'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z',
  },
  x: {
    color: '#000000',
    onDisc: 18,
    path: 'M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z',
  },
  reddit: {
    color: '#FF4500',
    path: 'M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z',
  },
};

const BUTTON = 'group w-14 flex flex-col items-center gap-1 rounded-lg py-1 text-[11px] leading-tight text-text-secondary whitespace-nowrap hover:text-text-primary';
const DISC = 'w-10 h-10 rounded-full flex items-center justify-center transition-transform group-hover:scale-105 motion-reduce:transform-none';

function Logo({ network }: { network: ShareNetwork }) {
  const { color, onDisc, path } = LOGOS[network];
  const size = onDisc ?? 40;
  return (
    <span className={DISC} style={{ background: onDisc ? color : '#fff' }}>
      <svg viewBox="0 0 24 24" width={size} height={size} fill={onDisc ? '#fff' : color} aria-hidden="true">
        <path d={path} />
      </svg>
    </span>
  );
}

/**
 * Facebook, WhatsApp, X, Reddit and Copy link (lib/share.ts), on the card after a save that came
 * out right and on the thank-you screen. `note` is the person's own words to start the post with;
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
  const LinkGlyph = copied === 'link' ? Check : Link;

  return (
    <div>
      {/* -ml-2: the first logo lines up with the text above, not its wider button */}
      <div role="group" aria-label="Tell people about OpenExtract" className="flex flex-wrap -ml-2">
        {SHARE_NETWORKS.map(n => (
          <button key={n.id} type="button" className={BUTTON} aria-label={`Share on ${n.label}`} onClick={() => share(n.id)}>
            <Logo network={n.id} />
            {n.label}
          </button>
        ))}
        <button type="button" className={BUTTON} onClick={() => copy(SITE_URL, 'link')}>
          <span className={`${DISC} bg-elevated border border-rule text-text-primary`}>
            <LinkGlyph size={18} aria-hidden="true" />
          </span>
          {copied === 'link' ? 'Copied' : 'Copy link'}
        </button>
      </div>
      <p aria-live="polite" className={copied === 'note' ? 'text-xs text-text-secondary mt-2' : 'sr-only'}>
        {copied === 'note' ? 'Your note is copied, so you can paste it into your post.' : copied === 'link' ? 'Link copied' : ''}
      </p>
    </div>
  );
}
