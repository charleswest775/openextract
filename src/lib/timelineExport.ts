import { TimelineEntry } from '../types/timeline';
import { attachmentLabels } from './attachmentSummary';
import { callOutcome } from './calls';
import { formatDate, formatTime, formatDuration } from './dates';

export type ExportFormat = 'pdf' | 'html' | 'csv' | 'txt';

// ── Helpers ──────────────────────────────────────────────────────────────────

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeCsv(s: string): string {
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

type MessagePayload = NonNullable<TimelineEntry['message']>;
type WhatsAppPayload = NonNullable<TimelineEntry['whatsapp']>;

// What a WhatsApp message without words was, in the words WhatsApp's own chat
// list uses (and the WhatsApp screen's previews, from the same engine).
const WHATSAPP_KINDS: Record<string, string> = {
  image: 'Photo', video: 'Video', audio: 'Audio', gif: 'GIF', sticker: 'Sticker',
  shared_location: 'Location', live_location: 'Live location', contact: 'Contact card',
  poll: 'Poll', link: 'Link', view_once: 'View-once message',
};

/** What kind of media a WhatsApp message is ("Photo", a document's name), or null for plain text, calls and notices. */
export function whatsAppMediaLabel(w: WhatsAppPayload): string | null {
  if (w.messageType === 'document') return w.attachmentLabel || 'Document';
  return WHATSAPP_KINDS[w.messageType] ?? null;
}

// The kind to name before a message's own words, when the words alone wouldn't
// say what it was: a photo's caption, a poll's question. A link's words are the link.
function captionLabel(w: WhatsAppPayload): string | null {
  return w.messageType === 'link' ? null : whatsAppMediaLabel(w);
}

/**
 * One line for a WhatsApp message: its words ("Photo · At the lake" under a
 * photo), else what happened ("Missed voice call", "Riley joined"), else what
 * it was ("Photo"), else its attachment's name. Empty only if the engine sent
 * nothing at all to go by.
 */
export function whatsAppText(w: WhatsAppPayload): string {
  const text = w.text?.trim();
  if (text) {
    const label = captionLabel(w);
    return label ? `${label} · ${text}` : text;
  }
  return w.eventText || whatsAppMediaLabel(w) || w.attachmentLabel || '';
}

/** Who said it, when that's worth saying: someone in a group (not you, not a notice, not a channel posting as itself). */
export function whatsAppSender(w: WhatsAppPayload): string | null {
  if (w.isFromMe || !w.sender || w.messageType === 'system' || w.chatType === 'individual') return null;
  return w.sender === w.conversationName ? null : w.sender;
}

/** Something that happened to a group ("Theo left the conversation"), which is no one's message. */
export function isGroupNotice(m: MessagePayload): boolean {
  return !!m.messageType?.startsWith('group_');
}

/** Who wrote a text, when that's worth saying: someone in a group (not you, not a notice), as whatsAppSender. */
export function messageSender(m: MessagePayload): string | null {
  return m.isGroup && !m.isFromMe && !isGroupNotice(m) ? m.sender || null : null;
}

// "Sent: On my way", "Received: See you", and in a group "Received from Ana: See you"
function saidBy(isFromMe: boolean, sender: string | null, said: string): string {
  return isFromMe ? `Sent: ${said}` : sender ? `Received from ${sender}: ${said}` : `Received: ${said}`;
}

function whatsAppDescription(w: WhatsAppPayload): string {
  const text = w.text?.trim();
  const label = text ? captionLabel(w) : null;
  const said = text
    ? (label ? `[${label}] ${text}` : text)
    : `[${w.eventText || whatsAppMediaLabel(w) || w.attachmentLabel || 'Message'}]`;
  // A notice ("Riley joined") is no one's: no Sent/Received in front
  if (w.messageType === 'system' || (!w.isFromMe && !w.sender)) return said;
  return saidBy(w.isFromMe, whatsAppSender(w), said);
}

/** What each kind of entry is called in a saved Timeline. */
const TYPE_LABELS: Record<TimelineEntry['type'], string> = {
  message: 'Message', whatsapp: 'WhatsApp', call: 'Call', photo: 'Photo',
  voicemail: 'Voicemail', note: 'Note', browser: 'Browser',
};

function entryDescription(e: TimelineEntry): string {
  switch (e.type) {
    case 'message': {
      const m = e.message!;
      const typeLabels: Record<string, string> = {
        attachment: '[Attachment]',
        audio: '[Audio message]',
        app: '[App message]',
        location: '[Location]',
        link: '[Link]',
        payment: '[Payment]',
        fitness: '[Fitness]',
        game: '[Game message]',
        digital_touch: '[Digital Touch]',
        handwriting: '[Handwriting]',
        system: '[System message]',
      };
      // Its files by name ("[Photo: IMG_4127.HEIC]"), after its words or in place of them
      const files = attachmentLabels(m.attachments, m.messageType).map(l => `[${l}]`).join(' ');
      if (files) return saidBy(m.isFromMe, messageSender(m), m.text ? `${m.text} ${files}` : files);
      const photos = m.photos?.length ?? 0;
      const photoLabel = photos > 1 ? `[${photos} photos]` : photos === 1 ? '[Photo]' : null;
      const text = m.text || (m.eventText && `[${m.eventText}]`) || photoLabel || typeLabels[m.messageType]
        || `[${m.messageType || 'No text'}]`;
      return isGroupNotice(m) ? text : saidBy(m.isFromMe, messageSender(m), text);
    }
    case 'call': {
      const c = e.call!;
      const parts = [
        c.direction === 'incoming' ? 'Incoming' : 'Outgoing',
        callOutcome(c) || c.status,
      ];
      // A missed call's length is its voicemail's, which has a line of its own
      if (c.duration > 0 && c.status !== 'missed') parts.push(formatDuration(c.duration));
      return parts.join(' - ');
    }
    case 'photo': {
      const p = e.photo!;
      const kind = p.kind === 'video' ? 'Video' : p.kind === 'live_photo' ? 'Live Photo' : p.kind === 'screenshot' ? 'Screenshot' : 'Photo';
      const dims = p.width && p.height ? ` (${p.width}x${p.height})` : '';
      const dur = p.duration > 0 ? ` ${formatDuration(p.duration)}` : '';
      return `[${kind}] ${p.filename}${dims}${dur}`;
    }
    case 'voicemail': {
      const v = e.voicemail!;
      const parts = [`[Voicemail] ${formatDuration(v.duration)}`];
      if (v.transcript) parts.push(`"${v.transcript}"`);
      return parts.join(' - ');
    }
    case 'note': {
      const n = e.note!;
      const preview = n.bodyPreview ? ` - ${n.bodyPreview}` : '';
      return `${n.title}${preview}`;
    }
    case 'browser': {
      const b = e.browser!;
      return `[${b.browserName === 'firefox' ? 'Firefox' : 'Safari'}] ${b.title || b.domain} (${b.url})`;
    }
    case 'whatsapp':
      return e.whatsapp ? whatsAppDescription(e.whatsapp) : '';
    default:
      return '';
  }
}

function entryContact(e: TimelineEntry): string {
  if (e.type === 'message' && e.message) {
    return e.message.conversationName || e.contactName || e.contactIdentifier || '';
  }
  // Never the chat's WhatsApp address: a chat with no number goes by its name alone
  if (e.type === 'whatsapp' && e.whatsapp) {
    return e.whatsapp.conversationName || e.contactName || '';
  }
  return e.contactName || e.contactIdentifier || '';
}

// ── CSV ──────────────────────────────────────────────────────────────────────

// A byte-order mark first: Excel on Windows reads a CSV without one in the computer's
// old code page, which garbles accents, other alphabets and emoji (the engine's CSVs have one too).
export const CSV_BOM = '\uFEFF';

function toCsv(entries: TimelineEntry[]): string {
  const header = 'Date,Time,Type,Contact,Description';
  const rows = entries.map(e => {
    return [
      escapeCsv(formatDate(e.timestamp) || ''),
      escapeCsv(formatTime(e.timestamp) || ''),
      escapeCsv(e.type),
      escapeCsv(entryContact(e)),
      escapeCsv(entryDescription(e)),
    ].join(',');
  });
  return CSV_BOM + [header, ...rows].join('\n');
}

// "1,234 events · Saved Nov 20, 2026"
function savedLine(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'event' : 'events'} · Saved ${new Date().toLocaleDateString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
  })}`;
}

// ── Plain text ───────────────────────────────────────────────────────────────

function toText(entries: TimelineEntry[], title: string): string {
  const lines: string[] = [title, savedLine(entries.length)];
  let lastDate: string | null = null;
  for (const e of entries) {
    const d = formatDate(e.timestamp) || 'Unknown date';
    if (d !== lastDate) {
      lastDate = d;
      lines.push('', d, '-'.repeat(Math.max(10, d.length)));
    }
    const contact = entryContact(e);
    lines.push('', [formatTime(e.timestamp) || '--:--', TYPE_LABELS[e.type] ?? e.type, contact].filter(Boolean).join(' · '));
    lines.push(entryDescription(e));
  }
  return lines.join('\n') + '\n';
}

// ── HTML (also the page printed for the PDF) ─────────────────────────────────

function toHtml(entries: TimelineEntry[], title: string): string {
  const TYPE_COLORS: Record<string, string> = {
    message: '#007AFF', whatsapp: '#128C7E', call: '#30d158', photo: '#AF52DE',
    voicemail: '#ff9f0a', note: '#5AC8FA', browser: '#34C759',
  };

  let body = '';
  let lastDate = '';

  for (const e of entries) {
    const d = formatDate(e.timestamp) || 'Unknown date';
    if (d !== lastDate) {
      lastDate = d;
      body += `<h2 style="margin:24px 0 8px;border-bottom:1px solid #e0e0e0;padding-bottom:4px;font-size:16px">${escapeHtml(d)}</h2>\n`;
    }

    const time = formatTime(e.timestamp) || '--:--';
    const color = TYPE_COLORS[e.type] || '#888';
    const typeLabel = TYPE_LABELS[e.type] ?? e.type;
    const contact = entryContact(e);
    const contactHtml = contact ? ` &mdash; <strong>${escapeHtml(contact)}</strong>` : '';

    body += `<div class="entry" style="margin:4px 0;padding:6px 10px;border-left:3px solid ${color};background:#fafafa;border-radius:4px;font-size:13px">`;
    body += `<span style="color:#888;font-size:11px">${escapeHtml(time)}</span> `;
    body += `<span style="background:${color};color:#fff;padding:1px 6px;border-radius:3px;font-size:10px;font-weight:700;letter-spacing:0.03em">${escapeHtml(typeLabel)}</span>`;
    body += contactHtml;
    body += `<div style="margin-top:2px;white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(entryDescription(e))}</div>`;
    body += `</div>\n`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; color: #222; }
  h1 { font-size: 22px; margin-bottom: 4px; }
  .meta { font-size: 12px; color: #888; margin-bottom: 16px; }
  @media print {
    body { max-width: none; padding: 0; }
    h2 { break-after: avoid; }
    .entry { break-inside: avoid; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<div class="meta">${escapeHtml(savedLine(entries.length))}</div>
${body}
</body>
</html>`;
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * The saved Timeline (or a person's history) in `format`. 'pdf' is the web page,
 * for the main process to print (exportHtmlPdf); the others are the file itself.
 * `title` heads the page and the text ("Timeline" unless given).
 */
export function formatTimeline(entries: TimelineEntry[], format: ExportFormat, { title = 'Timeline' }: { title?: string } = {}): string {
  switch (format) {
    case 'csv': return toCsv(entries);
    case 'txt': return toText(entries, title);
    case 'html':
    case 'pdf': return toHtml(entries, title);
  }
}

export const FORMAT_FILTERS: Record<ExportFormat, { name: string; extensions: string[] }> = {
  pdf: { name: 'PDF Document', extensions: ['pdf'] },
  html: { name: 'HTML Document', extensions: ['html'] },
  csv: { name: 'CSV Spreadsheet', extensions: ['csv'] },
  txt: { name: 'Plain Text', extensions: ['txt'] },
};
