/**
 * The part of OpenExtract an engine call belongs to, in the words people see on screen
 * ("Photos", "Messages"), so a report and the activity log can say "Photos was slow"
 * rather than "list_photos 12.4 s". Used by the main process (activityLog.ts) and the
 * window (src/lib/feedback.ts), so it imports nothing.
 */

// First match wins, so the more particular names come before the general ones.
const AREAS: [RegExp, string][] = [
  [/^app:/, 'OpenExtract itself'],
  [/^backup\./, 'Back up my iPhone'],
  [/^(?:export_|save_|pdf:|plan_pdf_parts$|plan_everything$|write_file$)/, 'Saving'],
  // A Messages conversation's or a WhatsApp chat's Media view
  [/chat_(?:media|pictures)/, 'Chat media'],
  [/whatsapp/, 'WhatsApp'],
  [/photo|album|face/, 'Photos'],
  [/voice_memo/, 'Voice Memos'],
  [/^(?:list_files|get_file)$/, 'Files'],
  [/voicemail/, 'Voicemail'],
  [/podcast/, 'Podcasts'],
  [/calendar/, 'Calendar'],
  [/browser_history/, 'Web history'],
  [/recover/, 'Recover deleted'],
  [/(?:^|_)calls?(?:_|$)/, 'Calls'],
  [/contact/, 'Address book'],
  [/note/, 'Notes'],
  [/year_counts|on_day/, 'Year and Timeline'],
  [/conversation|message|attachment/, 'Messages'],
  [/stats/, 'Backup details'],
  // check_missing: what isn't in it (python/missing_data.py)
  [/backup|password|ping|^check_missing$/, 'Opening the backup'],
];

/** "Photos" for list_photos, "Saving" for export_calls, … or null for a call people wouldn't know. */
export function engineArea(method: string): string | null {
  const m = String(method ?? '');
  for (const [pattern, area] of AREAS) if (pattern.test(m)) return area;
  return null;
}

/** The areas of several calls, each once, in the order first seen. */
export function engineAreas(methods: string[]): string[] {
  const out: string[] = [];
  for (const m of methods) {
    const area = engineArea(m);
    if (area && !out.includes(area)) out.push(area);
  }
  return out;
}
