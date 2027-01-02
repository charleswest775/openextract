/**
 * "Start here.html", the page in a Save everything folder (saveEverything.ts) that says what's in it:
 * for someone who opens the folder in ten years, on a computer without OpenExtract or the internet.
 * So it's one plain file: links to what's beside it, no scripts, nothing fetched.
 */

export interface StartLink {
  label: string;
  /** Where the file or folder is on this computer: the page links to it from where the page is. */
  path: string;
}

export interface StartKind {
  /** "Messages" */
  label: string;
  /** What its files are, and how to open them. */
  about?: string;
  /** "12,192 messages in 97 conversations", when it was saved. */
  text?: string;
  /** Why it isn't here, when it wasn't. */
  left?: string;
  /** What couldn't be saved of it, what the backup doesn't have, and anything else to know. */
  lost?: string[];
  absent?: string[];
  notes?: string[];
  open?: StartLink[];
  /** A long list, closed until it's clicked: "All 97 conversations". */
  more?: { label: string; links: StartLink[] };
}

export interface StartPage {
  /** Whose: "Maren's iPhone". */
  iphone: string;
  /** The folder the page is in. */
  root: string;
  /** 'saving' until it's over: what a save cut short, by a flat battery even, leaves behind. */
  state: 'saving' | 'finished' | 'stopped';
  savedOn: Date;
  backedUp?: string | null;
  ios?: string | null;
  kinds: StartKind[];
  /** What the backup lacks that goes with no kind above. */
  absent: string[];
  /** What OpenExtract doesn't read. */
  notRead: string;
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const longDate = (when: Date | string | null | undefined): string => {
  const d = when ? new Date(when) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '';
};

/** A link from the page to `path`, which is in the page's folder or one inside it. */
export function hrefFrom(root: string, path: string): string {
  const parts = (p: string) => p.split(/[\\/]+/).filter(Boolean);
  return parts(path).slice(parts(root).length).map(encodeURIComponent).join('/');
}

const CSS = `
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 720px; margin: 0 auto; padding: 32px 20px 64px; background: #f5f5f5; color: #111; line-height: 1.5; }
h1 { font-size: 28px; margin: 0 0 4px; }
h2 { font-size: 18px; margin: 36px 0 10px; }
h3 { font-size: 16px; margin: 0; }
p { margin: 6px 0; }
.when, .about { color: #555; font-size: 14px; }
.warn { background: #fff4e0; border: 1px solid #f0d6a8; border-radius: 8px; padding: 12px 16px; }
section { background: #fff; border: 1px solid #e5e5e5; border-radius: 8px; padding: 14px 18px; margin: 0 0 12px; }
section.left { background: none; border-style: dashed; }
a { color: #0b57d0; }
.open a { margin-right: 16px; }
.lost { color: #a3261b; }
summary { cursor: pointer; margin-top: 8px; }
details ul { columns: 2 260px; padding-left: 20px; margin: 8px 0 0; }
li { overflow-wrap: anywhere; }
@media print { body { background: #fff; } details ul { columns: 2; } }
`;

function kindHtml(kind: StartKind, root: string): string {
  const to = ({ label, path }: StartLink) => `<a href="${hrefFrom(root, path)}">${escape(label)}</a>`;
  const lines = (className: string, all: string[] = []) => all.map(line => `<p class="${className}">${escape(line)}</p>`);
  const here = kind.text !== undefined;
  return [
    `<section${here ? '' : ' class="left"'}>`,
    `<h3>${escape(kind.label)}</h3>`,
    ...(kind.text ? [`<p><strong>${escape(kind.text)}</strong></p>`] : []),
    ...lines('about', kind.left ? [kind.left] : []),
    ...lines('about', kind.about && here ? [kind.about] : []),
    ...(kind.open?.length ? [`<p class="open">${kind.open.map(to).join(' ')}</p>`] : []),
    ...(kind.more?.links.length ? [`<details><summary>${escape(kind.more.label)}</summary><ul>`
      + `${kind.more.links.map(l => `<li>${to(l)}</li>`).join('')}</ul></details>`] : []),
    ...lines('lost', kind.lost),
    ...lines('about', kind.absent),
    ...lines('about', kind.notes),
    '</section>',
  ].join('\n');
}

export function startHere(page: StartPage): string {
  const { iphone, root, kinds } = page;
  const made = longDate(page.backedUp);
  const here = kinds.filter(k => k.text !== undefined);
  const left = kinds.filter(k => k.text === undefined && k.left);
  const missing = [...kinds.filter(k => k.text === undefined && !k.left).flatMap(k => k.absent ?? []), ...page.absent];
  const from = [made && `made on ${made}`, page.ios && `iOS ${page.ios}`].filter(Boolean).join(', ');
  const title = `What was saved from ${iphone}`;
  const list = (items: string[]) => `<ul>${items.map(i => `<li>${escape(i)}</li>`).join('')}</ul>`;
  return [
    '<!DOCTYPE html>',
    `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${CSS}</style></head><body>`,
    `<h1>${escape(iphone)}</h1>`,
    `<p class="when">Saved on ${escape(longDate(page.savedOn))} from an iPhone backup${from ? ` (${escape(from)})` : ''}.</p>`,
    page.state === 'finished' ? '' : `<p class="warn">This save ${page.state === 'saving' ? "wasn't finished when this page was written" : 'stopped before it was finished'}. What's listed under “What's here” is complete. The rest is still in the backup.</p>`,
    "<h2>What's here</h2>",
    here.length ? here.map(k => kindHtml(k, root)).join('\n') : '<p>Nothing yet.</p>',
    ...(left.length ? ["<h2>What isn't here</h2>", left.map(k => kindHtml(k, root)).join('\n')] : []),
    ...(missing.length ? ["<h2>What the backup doesn't have</h2>", list(missing)] : []),
    '<h2>Good to know</h2>',
    list([
      'This folder is all you need: nothing here uses the internet or a special program. Keep it together when you move or copy it, so the links and pictures keep working.',
      'Pages (.html) open in any web browser, and spreadsheets (.csv) in Excel, Numbers or Google Sheets.',
      `${page.notRead} They're only in the iPhone and its backup.`,
      'Messages and photos deleted on the iPhone before the backup was made aren\'t here.',
    ]),
    '<p class="when">Made with OpenExtract, a free program that reads iPhone backups: openextract.app</p>',
    '</body></html>',
    '',
  ].filter(line => line !== '').join('\n') + '\n';
}
