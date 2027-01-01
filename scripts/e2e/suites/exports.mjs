// Every way to save data out of a backup: each kind and format on "Save to this computer", and
// the Save buttons on each screen (conversation, bulk, notes, address book, people, timeline,
// calls, voicemail, photos, web history, recovered messages, and Podcasts, Voice Memos and
// Calendar when the backup has them). Files are checked for count and
// format, not just existence.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, csvRows, launch, localDay, looksValid, noReactions, num, pdfStats, PHOTOS_HEADER, sleep, timing } from '../harness.mjs';

// Every kind on "Save to this computer" (ExportPanel's KINDS) with every format it offers, in
// the order its dialog lists them: the kind's own format first, then PDF, web page, spreadsheet,
// plain text (scripts/save-formats.test.mjs). scripts/e2e-coverage.test.mjs fails if ExportPanel
// gains a kind or format missing here.
export const PANEL_EXPORTS = {
  messages: ['pdf', 'html', 'csv', 'txt', 'pictures'],
  whatsapp: ['pdf', 'html', 'csv', 'txt', 'pictures'],
  photos: ['originals', 'jpeg'],
  contacts: ['vcf', 'csv'],
  calls: ['pdf', 'html', 'csv', 'txt'],
  voicemail: ['audio'],
  podcasts: ['opml', 'csv'],
  voice_memos: ['recordings', 'csv'],
  calendar: ['ics', 'csv'],
  notes: ['pdf', 'html', 'txt'],
  files: ['originals'],
  browser_history: ['pdf', 'html', 'csv', 'txt'],
};
// The four core formats, in that order: what a list of records saves as.
const RECORD = ['pdf', 'html', 'csv', 'txt'];
const escapeHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
// Rows in a saved record page (python/record_document.py: a heading row, then one per record),
// and lines in its plain text (one per record, starting with its date in brackets).
const pageRows = file => (fs.readFileSync(file, 'utf-8').match(/<tr>/g) || []).length - 1;
const textRecords = file => fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '').split('\n').filter(l => l.startsWith('[')).length;
const PANEL_LABELS = {
  messages: 'Messages', whatsapp: 'WhatsApp', photos: 'Photos & videos', contacts: 'Address book', calls: 'Call history',
  voicemail: 'Voicemail', podcasts: 'Podcasts', voice_memos: 'Voice Memos', calendar: 'Calendar', notes: 'Notes', files: 'Files',
  browser_history: 'Web history',
};

export default {
  name: 'exports',
  about: 'every export kind and format, from the Save panel and from each screen',
  needs: ['maren-encrypted'],
  async run({ target, backups, out, scratch }) {
    const b = backups['maren-encrypted'];
    const key = b.expected;
    // Exports go to the scratch folder (photos alone are over 100 MB); the PDFs worth looking
    // at are copied to the output folder at the end.
    const root = path.join(scratch, 'exports');
    const app = await launch(target);
    const ok = (name, res, extra = {}) => {
      const bad = res.files.filter(f => !looksValid(path.join(res.dir, f)));
      return check(name, res.clicked && res.notice?.kind === 'status' && /^Saved/.test(res.notice.text) && res.files.length > 0 && bad.length === 0 && (extra.pass ?? true),
        { notice: res.notice?.text?.split('\n')[0], files: res.files.length, bad: bad.slice(0, 5), ms: Math.round(res.ms ?? 0), ...extra.detail });
    };
    const run = async (dir, button, format, opts) => ({ dir, ...(await app.exportTo(dir, button, format, opts)) });
    // Save again into a folder where `changed` (files of the first save) now hold something of the
    // person's own: those are left alone, and the save adds `adds` files.
    const keeps = async (name, first, changed, button, format, adds, opts = {}) => {
      if (!changed.length || changed.some(f => !f)) return check(name, false, { files: first.files.slice(0, 5) });
      for (const f of changed) fs.writeFileSync(path.join(first.dir, f), "the person's own");
      const again = await run(first.dir, button, format, { ...opts, keep: true });
      const lost = changed.filter(f => fs.readFileSync(path.join(first.dir, f), 'utf-8') !== "the person's own");
      return check(name, again.notice?.kind === 'status' && lost.length === 0 && again.files.length === first.files.length + adds,
        { lost, files: [first.files.length, again.files.length], added: again.files.filter(f => !first.files.includes(f)).slice(0, 5) });
    };
    try {
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      const tiles = await app.homeTiles();
      let shareSeen = null;
      let thanksOpened = null;
      let exportCheckSeen = 0;
      let shareCard = null;
      let onScreen = null, afterRight = null;
      const prompts = async () => {
        const t = await app.text();
        // The "Pay it forward" card after an export: its buttons, in order (it shouldn't come in this
        // run: the price step on the first save is the run's ask). Say thanks opens the thank-you
        // note (and, like the ×, quiets the ask for the rest of the run); Escape closes it.
        const card = await app.eval(() => {
          const pay = [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === 'Pay $5');
          const box = pay?.closest('[role=status]');
          return box ? [...box.querySelectorAll('.hearth-ghost-btn, .hearth-primary-btn')].map(b => b.textContent.trim()) : null;
        });
        if (card && !shareSeen) {
          shareSeen = card;
          await app.eval(() => [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === 'Say thanks')?.click());
          thanksOpened = await app.waitFor(() => document.getElementById('feedback-title')?.textContent, null, 5_000);
          await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        }
        if (/Did that come out right/i.test(t)) {
          exportCheckSeen++;
          // One thing on screen after a save: the card, with the save's own notice inside it.
          onScreen ??= await app.eval(() => [...document.querySelectorAll('.save-notices > *, .notice-stack > *')]
            .filter(x => x.getClientRects().length).map(x => x.innerText.replace(/\s+/g, ' ')));
          // The price step was this run's ask, so "Looks right" only closes it
          await app.eval(() => [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === 'Looks right')?.click());
          await sleep(1500);
          afterRight ??= await app.eval(() => [...document.querySelectorAll('.save-notices > *, .notice-stack > *')].map(x => x.innerText));
        }
        if (/Know someone who needs this/.test(t) && !shareCard) {
          // Its links are recorded, not opened (App.opened())
          const buttons = await app.eval(() => [...[...document.querySelectorAll('.fixed [role=status]')].find(x => /Know someone who needs this/.test(x.textContent))
            .querySelectorAll('[role=group] button')].map(b => b.textContent.trim()));
          await app.opened();
          for (const name of ['Facebook', 'WhatsApp', 'X', 'Reddit']) {
            await app.eval(n => [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === n)?.click(), name);
          }
          await sleep(300);
          shareCard = { buttons, links: (await app.opened()).map(([, url]) => url) };
        }
        await app.eval(() => [...document.querySelectorAll('button')].filter(b => /^(Not now|Close|Dismiss|No thanks|×)$/.test(b.textContent.trim()) && b.closest('.fixed')).forEach(b => b.click()));
      };

      // WhatsApp chats in this backup: the answer key's when it has a "whatsapp" section, which the
      // engine must agree with; without one (an older backupgen), whatever the engine lists.
      const waKey = key.whatsapp ?? null;
      const engineChats = (await app.api('call', 'list_whatsapp_chats', { udid: key.udid })).value?.data?.conversations?.length ?? 0;
      const waChats = waKey ? waKey.chats.length : engineChats;
      if (waKey) check(`the engine lists the answer key's ${waChats} WhatsApp chats`, engineChats === waChats, engineChats);
      const waTotal = waKey ? waKey.chats.reduce((n, c) => n + c.message_count, 0) : null;
      // And its podcasts (maren has none: no Podcasts library)
      const podcasts = (await app.api('call', 'list_podcasts', { udid: key.udid })).value?.data?.podcasts ?? [];
      const followedFeeds = podcasts.filter(p => p.followed && p.feed_url).length;
      // Its voice memos and calendar events, as the engine lists them (the Save panel offers each only
      // when the backup has some): every recording, deleted ones too, and every event in every calendar
      const memos = (await app.api('call', 'list_voice_memos', { udid: key.udid })).value?.data?.voice_memos ?? [];
      const withAudio = memos.filter(m => m.audio_available);
      const calendars = (await app.api('call', 'list_calendars', { udid: key.udid })).value?.data?.calendars ?? [];
      const events = (await app.api('call', 'list_calendar_events', { udid: key.udid })).value?.data?.events ?? [];
      const ownEvents = events.filter(e => calendars.find(c => c.id === e.calendar_id)?.kind === 'normal').length;

      // ── Save to this computer: every kind × every format ──
      for (const [kind, formats] of Object.entries(PANEL_EXPORTS)) {
        // A kind the backup doesn't have isn't offered at all
        if (kind === 'whatsapp' && waChats === 0) {
          await app.open('Save to this computer', /Copy what's in this backup/);
          const offered = await app.eval(() => [...document.querySelectorAll('li')].some(li => li.innerText.trim().startsWith('WhatsApp')));
          check('Save panel: no WhatsApp on a backup without it', !offered);
          continue;
        }
        if (kind === 'podcasts' && podcasts.length === 0) {
          await app.open('Save to this computer', /Copy what's in this backup/);
          const offered = await app.eval(() => [...document.querySelectorAll('li')].some(li => li.innerText.trim().startsWith('Podcasts')));
          check('Save panel: no Podcasts on a backup without them', !offered);
          continue;
        }
        // Voice Memos is offered for recordings in Recently Deleted too: a save writes them
        // maren has nothing in the Files app: suites/files.mjs saves some
        if (kind === 'files' || (kind === 'voice_memos' && memos.length === 0) || (kind === 'calendar' && events.length === 0)) {
          await app.open('Save to this computer', /Copy what's in this backup/);
          const offered = await app.eval(l => [...document.querySelectorAll('li')].some(li => li.innerText.trim().startsWith(l)), PANEL_LABELS[kind]);
          check(`Save panel: no ${PANEL_LABELS[kind]} on a backup without them`, !offered);
          continue;
        }
        for (const format of formats) {
          await app.open('Save to this computer', /Copy what's in this backup/);
          const dir = path.join(root, `panel-${kind}-${format}`);
          const label = PANEL_LABELS[kind];
          const res = await run(dir, () => app.eval(label => {
            const row = [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Save')
              .find(b => { let el = b; for (let i = 0; i < 6 && el; i++, el = el.parentElement) if (el.innerText?.startsWith(label)) return true; return false; });
            row?.click();
            return !!row;
          }, label), format, { mode: kind === 'messages' || kind === 'whatsapp' ? 'separate' : undefined });
          timing(`export ${kind} ${format}`, res.ms ?? 0);
          const files = res.files;
          const ext = f => path.extname(f).slice(1).toLowerCase();
          let pass = true, detail = {};
          if (kind === 'messages' && format !== 'pictures') { pass = files.filter(f => ext(f) === format).length === key.conversations.length; detail = { want: key.conversations.length }; }
          if (format === 'pictures') {
            // Every photo sent in the chats, as files in one folder and nothing else
            const want = (kind === 'messages' ? key.messages.filter(m => m.attachment)
              : waKey?.messages.filter(m => m.kind === 'image' && m.attachment?.available) ?? files).length;
            pass = files.length === want && files.every(f => path.dirname(f) === `${label} photos and videos`); detail = { want, names: files.slice(0, 3) };
          }
          if (kind === 'whatsapp' && format !== 'pictures') {
            const pages = files.filter(f => ext(f) === format && !f.includes('/'));
            pass = pages.length === waChats; detail = { pages: pages.length, want: waChats };
            if (waKey && format === 'csv') {
              // One row per message, notices included
              const rows = pages.reduce((n, f) => n + csvRows(path.join(dir, f)), 0);
              pass = pass && rows === waTotal; detail.rows = rows; detail.wantRows = waTotal;
            }
            if (waKey && format === 'txt') {
              const text = pages.map(f => fs.readFileSync(path.join(dir, f), 'utf-8')).join('\n');
              const lost = waKey.messages.filter(m => m.kind === 'text' && !text.includes(m.text));
              pass = pass && lost.length === 0; detail.lost = lost.slice(0, 3).map(m => `${m.chat} #${m.sort}`);
            }
            if (waKey && format === 'html') {
              // The photos, voice messages, documents and map previews that are in the backup, copied beside the pages
              const copied = files.filter(f => f.includes('/')).length;
              const want = waKey.messages.filter(m => m.attachment?.available || m.location).length;
              pass = pass && copied >= want; detail.copied = copied; detail.wantMedia = want;
            }
            if (waKey && format === 'pdf') {
              // Recordings, videos and documents, which a page can't show, in a folder beside their chat's PDF; photos only in it
              const beside = files.filter(f => f.includes('/'));
              const sent = waKey.messages.filter(m => m.attachment?.available && !/^image\//.test(m.attachment.mime_type));
              pass = pass && sent.length > 0 && beside.length === sent.length
                && beside.every(f => pages.includes(f.split('/')[0].replace(/_attachments$/, '.pdf')))
                && sent.every(m => beside.some(f => fs.statSync(path.join(dir, f)).size === m.attachment.bytes));
              detail.beside = beside; detail.wantBeside = sent.length;
            }
          }
          if (kind === 'photos') { const media = files.filter(f => /\.(jpe?g|heic|png|mov|mp4|gif)$/i.test(f)); pass = media.length === key.photos.length; detail = { media: media.length, want: key.photos.length }; }
          if (kind === 'contacts' && format === 'vcf') { const cards = files.map(f => (fs.readFileSync(path.join(dir, f), 'utf-8').match(/BEGIN:VCARD/g) || []).length).reduce((a, n) => a + n, 0); pass = cards === key.contacts.length; detail = { cards }; }
          if (kind === 'contacts' && format === 'csv') { const rows = csvRows(path.join(dir, files.find(f => ext(f) === 'csv'))); pass = rows === key.contacts.length; detail = { rows }; }
          // Calls and web history: one file, a row (or line) per record, in every format
          const records = (format, file) => (format === 'csv' ? csvRows(file) : format === 'html' ? pageRows(file) : format === 'txt' ? textRecords(file) : null);
          if (kind === 'calls') {
            const one = files.filter(f => ext(f) === format);
            const rows = one.length === 1 ? records(format, path.join(dir, one[0])) : -1;
            const shown = tiles.Calls;
            pass = one.length === 1 && files.length === 1 && (rows === null || rows === shown); detail = { files, rows, shown };
          }
          // Every list's voicemails, deleted ones too, each whose audio is in the backup: an MP3 and the iPhone's original
          if (kind === 'voicemail') {
            const mp3s = files.filter(f => ext(f) === 'mp3'), originals = files.filter(f => /\/Original AMR\/.*\.amr$/.test(f));
            const want = key.voicemails.filter(v => v.audio_available ?? true).length;
            pass = mp3s.length === want && originals.length === want; detail = { mp3s: mp3s.length, originals: originals.length, want };
          }
          if (kind === 'podcasts' && format === 'opml') {
            const opml = files.filter(f => ext(f) === 'opml');
            const outlines = opml.length === 1 ? (fs.readFileSync(path.join(dir, opml[0]), 'utf-8').match(/<outline\b[^>]*xmlUrl=/g) || []).length : -1;
            pass = outlines === followedFeeds; detail = { outlines, want: followedFeeds };
          }
          if (kind === 'podcasts' && format === 'csv') {
            const shows = files.find(f => /^Podcasts( \(\d+\))?\.csv$/.test(f));
            const rows = shows ? csvRows(path.join(dir, shows)) : -1;
            pass = rows === podcasts.length && files.some(f => /^Podcast episodes( \(\d+\))?\.csv$/.test(f)); detail = { rows, want: podcasts.length, files };
          }
          if (kind === 'notes') {
            // Every note in one file, Notes.<format>
            const one = files.length === 1 && files[0] === `Notes.${format}`;
            const text = one && format !== 'pdf' ? fs.readFileSync(path.join(dir, files[0]), 'utf-8') : '';
            const missing = format === 'pdf' ? [] : key.notes.filter(n => !text.includes(format === 'html' ? escapeHtml(n.title) : n.title)).map(n => n.title);
            pass = one && missing.length === 0; detail = { files, missing: missing.slice(0, 3), kb: Math.round(text.length / 1024) };
          }
          if (kind === 'browser_history') {
            const one = files.filter(f => ext(f) === format);
            const rows = one.length === 1 ? records(format, path.join(dir, one[0])) : -1;
            pass = one.length === 1 && files.length === 1 && (rows === null || rows === key.browser_history.length); detail = { files, rows };
          }
          if (kind === 'voice_memos' && format === 'recordings') {
            // A "Voice Memos" folder: every recording whose audio is in the backup (deleted ones in
            // Recently Deleted), and Voice Memos.csv with a row for every recording
            const audio = files.filter(f => /\.(m4a|qta|qt)$/i.test(f));
            const sheet = files.find(f => /(^|\/)Voice Memos\.csv$/.test(f));
            const rows = sheet ? csvRows(path.join(dir, sheet)) : -1;
            pass = audio.length === withAudio.length && rows === memos.length; detail = { audio: audio.length, want: withAudio.length, rows, wantRows: memos.length };
          }
          if (kind === 'voice_memos' && format === 'csv') {
            const sheet = files.filter(f => ext(f) === 'csv');
            const rows = sheet.length === 1 ? csvRows(path.join(dir, sheet[0])) : -1;
            pass = files.length === 1 && rows === memos.length; detail = { rows, want: memos.length, files };
          }
          if (kind === 'calendar' && format === 'ics') {
            // One calendar file per calendar with events, every event once
            const ics = files.filter(f => ext(f) === 'ics');
            const vevents = ics.reduce((n, f) => n + (fs.readFileSync(path.join(dir, f), 'utf-8').match(/^BEGIN:VEVENT\r?$/gm) || []).length, 0);
            const want = calendars.filter(c => c.event_count > 0).length;
            pass = ics.length === want && vevents === events.length; detail = { files: ics.length, want, vevents, wantEvents: events.length };
          }
          if (kind === 'calendar' && format === 'csv') {
            const sheet = files.filter(f => ext(f) === 'csv');
            const rows = sheet.length === 1 ? csvRows(path.join(dir, sheet[0])) : -1;
            pass = rows === events.length; detail = { rows, want: events.length };
          }
          if (format === 'pdf') { const stats = files.filter(f => !f.includes('/')).map(f => pdfStats(path.join(dir, f))); pass = pass && stats.every(s => s.header && s.pages > 0); }
          ok(`Save panel: ${kind} as ${format}`, res, { pass, detail });
          await prompts();
        }
      }
      // ── Save to this computer: a data bundle (docs/BUNDLE.md) ──
      {
        await app.open('Save to this computer', /Copy what's in this backup/);
        const dir = path.join(root, 'panel-bundle');
        await app.eval(() => [...document.querySelectorAll('summary')].find(s => s.textContent.trim() === 'For other programs')?.click());
        const res = await run(dir, () => app.eval(() => {
          const el = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Export');
          el?.click();
          return !!el;
        }), 'bundle');
        timing('export a data bundle', res.ms ?? 0);
        // One new folder holding the bundle
        const folder = res.files.find(f => f.endsWith('/manifest.json'))?.slice(0, -'manifest.json'.length) ?? '';
        const inBundle = name => path.join(dir, folder, name);
        const lines = name => fs.existsSync(inBundle(name)) ? fs.readFileSync(inBundle(name), 'utf-8').split('\n').filter(Boolean) : [];
        const manifest = folder ? JSON.parse(fs.readFileSync(inBundle('manifest.json'), 'utf-8')) : null;
        // Every file is in SHA256SUMS with its right hash, and nothing else is
        const sums = lines('SHA256SUMS').map(l => [l.slice(66), l.slice(0, 64)]);
        const files = res.files.filter(f => f.startsWith(folder)).map(f => f.slice(folder.length)).filter(f => f !== 'SHA256SUMS');
        const wrong = sums.filter(([f, h]) => !fs.existsSync(inBundle(f))
          || crypto.createHash('sha256').update(fs.readFileSync(inBundle(f))).digest('hex') !== h).map(([f]) => f);
        const voicemails = lines('voicemail.jsonl').map(l => JSON.parse(l));
        // Each voicemail as the answer key has it: its number (none for a caller with no number), and audio when it's in the backup
        const keyVoicemails = new Map(key.voicemails.map(v => [String(v.id ?? v.rowid), v]));
        const voicemailRight = v => { const k = keyVoicemails.get(String(v.id)); return !!k && (v.phone_number || null) === (k.sender ?? null)
          && !!v.audio_sha256 === (k.audio_available ?? true) && typeof v.is_spam === 'boolean'; };
        const detail = {
          format: manifest?.format, version: manifest?.schema_version, messages: lines('messages.jsonl').length,
          voicemails: voicemails.length, sums: sums.length, files: files.length, wrong: wrong.slice(0, 5),
        };
        const pass = manifest?.format === 'openextract-bundle' && manifest?.time_zone_used === 'UTC'
          && detail.messages === key.messages.length && voicemails.length === key.voicemails.length
          && voicemails.every(voicemailRight)
          && sums.length === files.length && wrong.length === 0;
        ok('Save panel: data bundle', res, { pass, detail });
        await prompts();
      }

      // "What's this worth to you?" asks once a run, on the first save, and then no card after exports.
      check('the price step asked once, on the first save: Pay $25 and save, then Save without paying',
        app.priceSteps?.length === 1 && app.priceSteps[0].join() === 'Pay $25 and save,Save without paying', app.priceSteps);
      check('no "Pay it forward" card after exports in a run where the price step asked', shareSeen === null && thanksOpened === null, shareSeen);
      {
        // The card itself still opens from the header's Pay it forward button, and Say thanks on it
        // opens the thank-you note.
        await app.eval(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Pay it forward' && !b.closest('[role=status]'))?.click());
        const headerCard = await app.waitFor(() => {
          const pay = [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === 'Pay $5');
          const box = pay?.closest('[role=status]');
          return box ? [...box.querySelectorAll('.hearth-ghost-btn, .hearth-primary-btn')].map(b => b.textContent.trim()) : null;
        }, null, 5_000);
        await app.eval(() => [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === 'Say thanks')?.click());
        const thanks = await app.waitFor(() => document.getElementById('feedback-title')?.textContent, null, 5_000);
        await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        check('the header\'s Pay it forward card has Say thanks and Pay $5, and Say thanks opens the thank-you note',
          headerCard?.join() === 'Say thanks,Pay $5' && thanks === 'Say thanks to Charles', { headerCard, thanks });
      }
      check('"Did this export come out right?" showed at most once', exportCheckSeen <= 1, exportCheckSeen);
      check('a save brings one card, with its "Saved" notice inside', onScreen?.length === 1 && /Saved.*Did that come out right\?/.test(onScreen[0]), onScreen);
      check('"Looks right" closes it, and no second card follows', afterRight?.length === 0, afterRight);
      check('a later save brings the share card, whose links hold only the site\'s address',
        JSON.stringify(shareCard) === JSON.stringify({
          buttons: ['Facebook', 'WhatsApp', 'X', 'Reddit', 'Copy link'],
          links: [
            'https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fwww.openextract.app',
            'https://api.whatsapp.com/send?text=https%3A%2F%2Fwww.openextract.app',
            'https://x.com/intent/tweet?url=https%3A%2F%2Fwww.openextract.app',
            'https://www.reddit.com/submit?url=https%3A%2F%2Fwww.openextract.app',
          ],
        }), shareCard);

      // ── One conversation, every format, and saving twice keeps both files ──
      await app.open('Messages', /\d+ conversations/);
      await app.click('Karin Lindqvist');
      await sleep(1500);
      {
        // PDF first, and preselected (the home page's "Save a conversation as a PDF" opens this)
        await app.click('Save conversation');
        const offered = await app.saveFormats();
        const picked = await app.eval(() => document.querySelector('[role=dialog] input[name=save-format]:checked')?.value);
        check('Save conversation offers PDF, web page, spreadsheet, plain text, then photos and videos only, PDF picked',
          offered?.join() === [...RECORD, 'pictures'].join() && picked === 'pdf', { offered, picked });
        await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      }
      for (const format of RECORD) {
        const dir = path.join(root, `conversation-${format}`);
        const res = await run(dir, 'Save conversation', format);
        timing(`export one conversation ${format}`, res.ms ?? 0);
        let pass = res.files.length === 1, detail = {};
        if (format === 'html') {
          // The page, and its photos in the folder named after it (OE-15).
          const pages = res.files.filter(f => !f.includes('/'));
          const folder = pages[0]?.replace(/\.html$/, '_attachments/');
          const attached = res.files.filter(f => folder && f.startsWith(folder));
          const imgs = pages[0] ? (fs.readFileSync(path.join(dir, pages[0]), 'utf-8').match(/<img /g) || []).length : 0;
          pass = pages.length === 1 && attached.length === res.files.length - 1 && imgs === 7;
          detail = { attached: attached.length, imgs };
        }
        if (format === 'pdf' && res.files[0]) { const s = pdfStats(path.join(dir, res.files[0])); pass = pass && s.photos === 7; detail = s; }
        if (format === 'csv' && res.files[0]) { const rows = csvRows(path.join(dir, res.files[0])); const want = key.messages.filter(m => m.chat_identifier === '+14065550107' && !m.is_reaction).length; pass = pass && rows >= want * 0.9; detail = { rows, want }; }
        ok(`conversation as ${format}`, res, { pass, detail });
        if (format === 'pdf') {
          await app.stubDialogs(dir);
          await app.clearNotices();
          await app.trackNotices();
          await app.click('Save conversation');
          await app.saveAs('pdf');
          await app.waitNotice();
          await sleep(300);
          const again = fs.readdirSync(dir).filter(f => f.endsWith('.pdf'));
          check('saving the same conversation again keeps the first file', again.length === 2 && again.some(f => f.includes(' (2).pdf')), again);
        }
        await prompts();
      }

      // ── Only some dates (OE-403): one conversation, several, and a WhatsApp chat ──
      {
        const KARIN = '+14065550107', THEO = [...key.conversations].sort((a, z) => z.message_count - a.message_count)[0].chat_identifier;
        const [from, to] = ['2026-01-01', '2026-03-31'];
        const inDates = m => localDay(m.date) >= from && localDay(m.date) <= to;
        const of = (...ids) => key.messages.filter(m => ids.includes(m.chat_identifier));
        // What's saved: this many messages, as every screen counts them, in a file that holds the reactions too
        const [karinAll, karin, two] = [of(KARIN), of(KARIN).filter(inDates), of(KARIN, THEO).filter(inDates)];
        const [whole, want, both] = [karinAll, karin, two].map(list => noReactions(list).length);
        check('the answer key has reactions in those dates', want < karin.length && whole < karinAll.length);
        // How many messages and reactions a saved file holds; a PDF's are only in the notice
        const held = file => file.endsWith('.csv') ? csvRows(file) : file.endsWith('.txt') ? textRecords(file)
          : file.endsWith('.html') ? (fs.readFileSync(file, 'utf-8').match(/<div class="msg /g) || []).length : null;
        const pages = res => res.files.filter(f => !f.includes('/')).map(f => path.join(res.dir, f));
        const saved = (res, n, rows = n) => {
          const held_ = pages(res).map(held);
          const says = new RegExp(`\\b${n.toLocaleString('en-US')} (?:WhatsApp )?messages?${rows > n ? ` and ${rows - n} reactions?` : ''}\\b`);
          return { pass: says.test(res.notice?.text ?? '') && (held_.includes(null) || held_.reduce((a, x) => a + x, 0) === rows), detail: { want: [n, rows], held: held_ } };
        };
        // Photos and videos only: that many files, in one folder, and no page of messages beside them
        const pictures = (res, n, folder = 'Messages photos and videos') => ({
          pass: res.files.length === n && res.files.every(f => f.startsWith(`${folder}/`) && !f.slice(folder.length + 1).includes('/') && /\.(jpe?g|heic|png|mov|mp4)$/i.test(f))
            && new RegExp(`^Saved ${n} photos?`).test(res.notice?.text ?? ''),
          detail: { want: n, names: res.files.slice(0, 4) },
        });
        const button = re => () => app.eval(src => {
          const el = [...document.querySelectorAll('button')].find(b => new RegExp(src).test(b.textContent.trim()) && !b.disabled);
          el?.click();
          return !!el;
        }, re.source);
        const dialogSays = async open => {
          await open();
          await app.saveFormats();
          await app.saveReady();
          const says = await app.eval(() => document.querySelector('[role=dialog]')?.innerText ?? '');
          await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
          return says;
        };

        await app.open('Messages', /\d+ conversations/);
        await app.click('Karin Lindqvist');
        await sleep(1000);
        const wholeSays = await dialogSays(button(/^Save conversation$/));
        check('with no dates, the Save window says it saves everything, and has From and To',
          wholeSays.includes(`All ${whole} messages`) && /Dates\s+(Any date\s+)?From\s+Pick a date\s+To\s+Pick a date/.test(wholeSays), wholeSays.slice(0, 200));

        // Most people press Save first and want the dates there: no Filter, just the window's own
        {
          const DIALOG = '[role=dialog]';
          const says = () => app.eval(() => document.querySelector('[data-save-count]')?.innerText ?? null);
          const saysSoon = text => app.waitFor(t => document.querySelector('[data-save-count]')?.innerText === t || null, text, 10_000);
          const canSave = () => app.eval(() => [...document.querySelectorAll('[role=dialog] button')].some(b => b.textContent.trim() === 'Save' && !b.disabled));
          const inWindow = (open, a, z) => async () => { await open(); await app.saveFormats(); await app.pickDates(a, z, { within: DIALOG }); return true; };
          const close = () => app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
          const one = button(/^Save conversation$/);
          const span = 'Jan 1 to Mar 31, 2026';

          await inWindow(one, from, to)();
          check('dates picked in the Save window: it counts their messages', !!(await saysSoon(`${want} messages, ${span}`)) && await canSave(), await says());
          await app.page.screenshot({ path: path.join(out, 'exports-save-dates.png') }).catch(() => {});
          // A start after the end: the end is asked for again, and can't be before it
          const press = selector => app.eval(s => { const e = document.querySelector(s); if (!e || e.disabled) return false; e.click(); return true; }, selector);
          const calendar = () => app.eval(() => ({
            asks: document.querySelector('[data-day-picker]')?.dataset.dayPicker ?? null, window: !!document.querySelector('#save-dialog-title'),
            days: [...document.querySelectorAll('[role=dialog] [data-date]')].map(e => e.dataset.day),
          }));
          for (const s of [`${DIALOG} [data-date=from]`, '[data-pick=months]', '[data-pick="2026-04"]', '[data-pick="2026-04-10"]']) { await press(s); await sleep(60); }
          const again = await calendar();
          check('a start after the end: the calendar asks for the end again', again.asks === 'to' && again.days.join() === '2026-04-10,', again);
          check('and no day before the start can be the end', !(await press('[data-pick="2026-04-09"]')) && (await calendar()).days[1] === '', await calendar());
          await app.page.keyboard.press('Escape');
          await sleep(60);
          const escaped = await calendar();
          check('Escape closes the calendar, not the Save window', escaped.asks === null && escaped.window, escaped);
          const since = noReactions(of(KARIN)).filter(m => localDay(m.date) >= from).length;
          await app.pickDates(from, '', { within: DIALOG });
          check('one of the two is enough', !!(await saysSoon(`${since} messages, from Jan 1, 2026 on`)), await says());
          // The first and the last day of the conversation are in, whole
          const days = noReactions(of(KARIN)).map(m => localDay(m.date)).sort();
          await app.pickDates(days[0], days.at(-1), { within: DIALOG });
          check('the first and the last day are in', !!(await app.waitFor(n => document.querySelector('[data-save-count]')?.innerText.startsWith(`${n} messages, `) || null, whole, 10_000)), await says());
          const none = [...new Set(key.messages.map(m => localDay(m.date)))].sort().find(d => d > days[0] && d < days.at(-1) && !of(KARIN).some(m => localDay(m.date) === d));
          await app.pickDates(none, none, { within: DIALOG });
          check('dates with nothing: it says so, and Save is off', !!(await saysSoon('No messages from these dates, so nothing to save')) && !(await canSave()), await says());
          await app.click('Any date', { within: DIALOG });
          check('Any date is all of it again', !!(await saysSoon(`All ${whole} messages`)) && await canSave(), await says());
          await close();

          for (const format of RECORD) {
            const res = await run(path.join(root, `window-dates-${format}`), inWindow(one, from, to), format);
            ok(`dates picked in the Save window: ${want} messages as ${format}`, res, saved(res, want, karin.length));
            await prompts();
          }
          const photos = karin.filter(m => m.attachment).length;
          const only = await run(path.join(root, 'window-dates-pictures'), inWindow(one, from, to), 'pictures');
          ok(`dates picked in the Save window: only the ${photos} photo${photos === 1 ? '' : 's'} from them`, only, pictures(only, photos));
          await prompts();
          const screen = await app.eval(() => ({ button: [...document.querySelectorAll('[data-save-buttons] button')].map(b => b.textContent.trim()), filter: [...document.querySelectorAll('button')].find(b => /^Filter/.test(b.textContent.trim()))?.textContent.trim() }));
          check('they are that save\'s alone: the screen and its Filter are as they were', screen.button.join() === 'Save conversation' && screen.filter === 'Filter', screen);
          await one();
          await app.saveFormats();
          check('and the next save starts from everything', (await says()) === `All ${whole} messages`, await says());
          await close();

          // All of them, from Save to computer: the conversations with nothing from those dates make no file
          const spring = noReactions(key.messages.filter(inDates));
          const chats = new Set(spring.map(m => m.chat_identifier)).size;
          const all = () => app.eval(() => {
            const row = [...document.querySelectorAll('li')].find(li => li.innerText.startsWith('Messages'));
            row?.querySelector('button').click();
            return !!row;
          });
          await app.open('Save to this computer', /Or save one kind/);
          await inWindow(all, from, to)();
          check('Save to computer: how many messages in how many conversations', !!(await saysSoon(`${spring.length.toLocaleString('en-US')} messages in ${chats} conversations, ${span}`)), await says());
          await close();
          const every = await run(path.join(root, 'window-dates-all'), inWindow(all, from, to), 'csv');
          ok(`Save to computer: ${chats} conversations' messages from those dates`, every, { pass: every.files.length === chats && saved(every, spring.length, key.messages.filter(inDates).length).pass, detail: { want: [chats, spring.length], notice: every.notice?.text } });
          await prompts();
          await app.open('Messages', /\d+ conversations/);
          await app.click('Karin Lindqvist');
          await sleep(1000);
        }

        await app.click('Filter');
        await app.pickDates(from, to);
        const these = button(new RegExp(`^Save ${want} messages$`));
        await app.waitFor(n => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === `Save ${n} messages`) || null, want, 15_000);
        const says = await dialogSays(these);
        check('the Save window starts from the dates under Filter', says.includes(`${want} messages, Jan 1 to Mar 31, 2026`), says.slice(0, 200));
        // Beside it, every conversation with messages from those dates
        const spring = noReactions(key.messages.filter(inDates)), many = new Set(spring.map(m => m.chat_identifier)).size;
        const listed = button(new RegExp(`^Save ${many} conversations$`));
        const allSays = await dialogSays(listed);
        check(`the button beside it is for all ${many} listed, from those dates`, allSays.startsWith(`Save ${many} conversations`) && allSays.includes(`${spring.length.toLocaleString('en-US')} messages, Jan 1 to Mar 31, 2026`), allSays.slice(0, 200));
        for (const format of RECORD) {
          const res = await run(path.join(root, `dates-${format}`), these, format);
          ok(`a conversation's ${want} messages from January to March as ${format}`, res, saved(res, want, karin.length));
          await prompts();
        }
        const all = await run(path.join(root, 'dates-all'), listed, 'csv');
        ok(`all ${many} conversations' messages from those dates`, all, { pass: all.files.length === many && saved(all, spring.length, key.messages.filter(inDates).length).pass, detail: { want: [many, spring.length], notice: all.notice?.text } });
        await prompts();
        const photosOf = list => list.filter(m => m.attachment).length;
        const only = await run(path.join(root, 'dates-pictures'), these, 'pictures');
        ok(`only a conversation's ${photosOf(karin)} photos from those dates`, only, pictures(only, photosOf(karin)));
        await prompts();

        await app.click('Select');
        await sleep(300);
        for (const n of ['Karin Lindqvist', 'Theo Navarro']) await app.click(n);
        await sleep(300);
        const picked = button(/^Save 2 conversations$/);
        const bothSay = await dialogSays(picked);
        check('the Save window says how many messages the picked conversations have from those dates', bothSay.includes(`${both.toLocaleString('en-US')} messages, Jan 1 to Mar 31, 2026`), bothSay.slice(0, 300));
        for (const [format, mode] of [['csv', 'separate'], ['txt', 'merged'], ['html', 'merged'], ['pdf', 'separate']]) {
          const res = await run(path.join(root, `dates-bulk-${format}-${mode}`), picked, format, { mode });
          ok(`2 conversations' ${both} messages from those dates as ${format}, ${mode}`, res, saved(res, both, two.length));
          await prompts();
        }
        const onlyPhotos = await run(path.join(root, 'dates-bulk-pictures'), picked, 'pictures');
        ok(`only 2 conversations' ${photosOf(two)} photos from those dates`, onlyPhotos, pictures(onlyPhotos, photosOf(two)));
        await prompts();
        await app.click('Done');
        await app.click('Any date');

        // WhatsApp: a chat from the day after its first message to the day before its last
        const waMessages = c => waKey.messages.filter(m => m.chat === c.chat);
        const chat = waKey && [...waKey.chats].sort((a, z) => z.message_count - a.message_count)[0];
        const days = chat ? [...new Set(waMessages(chat).map(m => localDay(m.date)))].sort() : [];
        if (days.length > 2) {
          const [first, last] = [days[1], days.at(-2)];
          const n = waMessages(chat).filter(m => localDay(m.date) >= first && localDay(m.date) <= last).length;
          await app.open('WhatsApp', /\d+ chats?/);
          await app.click(chat.name);
          await app.click('Filter');
          await app.pickDates(first, last);
          await app.waitFor(n => [...document.querySelectorAll('button')].some(b => new RegExp(`^Save ${n} messages?$`).test(b.textContent.trim())) || null, n, 15_000);
          for (const format of RECORD) {
            const res = await run(path.join(root, `dates-whatsapp-${format}`), button(new RegExp(`^Save ${n} messages?$`)), format);
            ok(`a WhatsApp chat's ${n} messages from ${first} to ${last} as ${format}`, res, format === 'html' ? { pass: new RegExp(`\\b${n} messages?\\b`).test(res.notice?.text ?? '') } : saved(res, n));
            await prompts();
          }
          const photos = waMessages(chat).filter(m => m.kind === 'image' && m.attachment?.available && localDay(m.date) >= first && localDay(m.date) <= last).length;
          const these = button(new RegExp(`^Save ${n} messages?$`));
          if (photos) {
            const res = await run(path.join(root, 'dates-whatsapp-pictures'), these, 'pictures');
            ok(`only a WhatsApp chat's ${photos} photos from those dates`, res, pictures(res, photos, 'WhatsApp photos and videos'));
          } else {
            await these();
            await app.saveFormats();
            await app.eval(() => document.querySelector('[role=dialog] input[value=pictures]').click());
            const none = await app.waitFor(() => document.querySelector('[data-save-count]')?.innerText.match(/^(No photos or videos from these dates, so nothing to save|.* in this backup)$/)?.[0] ?? null, null, 10_000);
            const off = await app.eval(() => [...document.querySelectorAll('[role=dialog] button')].some(b => b.textContent.trim() === 'Save' && b.disabled));
            check('a WhatsApp chat with no photos from those dates says so, and Save is off', !!none && off, { none, off });
            await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
          }
          await prompts();
          await app.click('Any date');
        }
      }

      // ── A conversation's Media view: Save writes its photos into "<name> media", and again copies nothing ──
      {
        await app.open('Messages', /\d+ conversations/);
        await app.click('Karin Lindqvist');
        await app.click('Media', { within: '[aria-label=Show]' });
        const save = () => app.eval(() => {
          const el = [...document.querySelectorAll('button')].find(b => /^Save \d+ photos/.test(b.textContent.trim()) && !b.disabled);
          el?.click();
          return !!el;
        });
        await app.waitFor(() => [...document.querySelectorAll('button')].some(b => /^Save \d+ photos/.test(b.textContent.trim()) && !b.disabled) || null, null, 15_000);
        const dir = path.join(root, 'conversation-media');
        const res = await run(dir, save);
        const inFolder = res.files.filter(f => f.startsWith('Karin Lindqvist media/'));
        ok('a conversation\'s photos, from its Media view', res, { pass: inFolder.length === 7 && inFolder.length === res.files.length, detail: { files: res.files.slice(0, 8) } });
        const again = await run(dir, save, undefined, { keep: true });
        check('saving them again into the same folder copies nothing twice', again.notice?.kind === 'status'
          && /already saved/.test(again.notice.text) && again.files.length === res.files.length, { notice: again.notice?.text, files: again.files.length });
        await prompts();

        // From there, every conversation's: the dialog opens on photos and videos only (OE-326)
        const everyone = 'Save from all conversations';
        const buttons = () => app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^(Save|Select|Done)/.test(t)).join());
        const was = await buttons();
        await app.click(everyone);
        await app.saveFormats();
        const dialog = await app.eval(() => ({ picked: document.querySelector('[role=dialog] input[name=save-format]:checked')?.value,
          modes: [...document.querySelectorAll('[role=dialog] input[name=save-mode]')].filter(i => i.checkVisibility({ visibilityProperty: true })).length, text: document.querySelector('[role=dialog]')?.innerText }));
        check('Save from all conversations: every one, on photos and videos only, with no question about files', dialog.picked === 'pictures'
          && dialog.modes === 0 && dialog.text.startsWith(`Save ${key.conversations.length} conversations`), dialog);
        await app.page.screenshot({ path: path.join(out, 'exports-pictures-dialog.png') }).catch(() => {});
        await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        await sleep(300);
        const left = await buttons();
        check('Cancel leaves the screen as it was, with nothing ticked', left === was && !/Select|Done|selected/.test(left), { was, left });
        const photos = key.messages.filter(m => m.attachment);
        const folder = 'Messages photos and videos';
        const every = await run(path.join(root, 'pictures-all'), everyone, 'pictures');
        const says = new RegExp(`^Saved ${photos.length} photos\\s+From the ${new Set(photos.map(m => m.chat_identifier)).size} conversations that have any`);
        ok(`every conversation's ${photos.length} photos, in one folder`, every, { pass: every.files.length === photos.length
          && every.files.every(f => path.dirname(f) === folder) && says.test(every.notice.text)
          && every.files.some(f => /^Karin Lindqvist \d{4}-\d\d-\d\d \d\d\.\d\d( from me)?( \(\d+\))?\.jpe?g$/.test(path.basename(f))),
        detail: { names: every.files.slice(0, 5), notice: every.notice?.text } });
        // Again, once one of them is the person's own file: that one is kept, and saved beside it
        await keeps('saving them again keeps what is there and adds only what is missing', every, [every.files[0]], everyone, 'pictures', 1);
        await app.click('Messages', { within: '[aria-label=Show]' });
        await prompts();
      }

      // ── Several conversations: one file each, and all in one ──
      for (const mode of ['separate', 'merged']) {
        await app.open('Messages', /\d+ conversations/);
        await app.click('Select');
        await sleep(300);
        for (const n of ['Karin Lindqvist', 'Theo Navarro', 'Switchbacks']) await app.click(n);
        await sleep(300);
        const dir = path.join(root, `bulk-${mode}`);
        const res = await run(dir, () => app.eval(() => {
          const el = [...document.querySelectorAll('button')].find(b => /^Save \d+ conversation/.test(b.textContent.trim()));
          el?.click();
          return !!el;
        }), 'pdf', { mode });
        timing(`export 3 conversations pdf ${mode}`, res.ms ?? 0);
        const stats = res.files.map(f => pdfStats(path.join(dir, f)));
        const photos = stats.reduce((a, s) => a + s.photos, 0);
        ok(`3 conversations as PDF, ${mode}`, res, { pass: res.files.length === (mode === 'merged' ? 1 : 3) && photos === 28, detail: { photos, pages: stats.reduce((a, s) => a + s.pages, 0) } });
        await app.click('Done');
        await prompts();
      }

      // ── All in one file, saved again into the same folder ──
      for (const format of RECORD) {
        await app.open('Messages', /\d+ conversations/);
        await app.click('Select');
        await sleep(300);
        // No attachments in the count: just the page each save writes
        for (const n of ['Karin Lindqvist', 'Theo Navarro']) await app.click(n);
        await sleep(300);
        const button = () => app.eval(() => {
          const el = [...document.querySelectorAll('button')].find(b => /^Save \d+ conversation/.test(b.textContent.trim()));
          el?.click();
          return !!el;
        });
        const first = await run(path.join(root, `merged-again-${format}`), button, format, { mode: 'merged' });
        await prompts();
        // A web page's second save brings its own folder of the same files
        const beside = first.files.filter(f => f.includes('/')).length;
        await keeps(`saving all in one ${format} again keeps the first`, first, first.files.filter(f => !f.includes('/')), button, format, 1 + beside, { mode: 'merged' });
        await app.click('Done');
        await prompts();
      }

      // ── Each screen's own Save button ──
      // formats: what its dialog offers, in order ([null]: it saves straight away, no dialog)
      const screens = [
        { name: 'Notes', ready: /\d+ notes?/, button: 'Save note', formats: ['pdf', 'html', 'txt'] },
        { name: 'Address book', ready: /\d+ cards?/, button: 'Save contacts', formats: ['vcf', 'csv'] },
        { name: 'Calls', ready: /\d+ calls?/, button: 'Save', formats: RECORD },
        { name: 'Voicemail', ready: /\d+ voicemails?/, button: 'Save', formats: [null] },
        { name: 'Web history', ready: /Most Visited Sites|Browsing Activity/, button: 'Save', formats: RECORD },
        { name: 'Timeline', ready: /[\d,]+ events/, button: 'Save', formats: RECORD },
        // Only on a backup with a Podcasts library
        ...(podcasts.length ? [{ name: 'Podcasts', ready: /\d+ podcasts?/, button: 'Save', formats: ['opml', 'csv'] }] : []),
        // Only with voice memos, and with calendar events (the person's own, with Save all beside it when there are others)
        ...(memos.length ? [{ name: 'Voice Memos', ready: /\d+ recordings?/, button: 'Save', formats: withAudio.length ? ['recordings', 'csv'] : ['csv'] }] : []),
        ...(events.length ? [{ name: 'Calendar', ready: /\d+ events?/, button: ownEvents < events.length ? `Save ${ownEvents} events` : 'Save', formats: ['ics', 'csv'] }] : []),
      ];
      // Waits for the button: a screen's Save can turn up or be enabled after its ready text. 'Save' is the
      // screen's own, at the right end, whatever number it says
      const clickSave = async label => !!(await app.waitFor(label => {
        const own = label === 'Save' ? [...document.querySelectorAll('[data-save-buttons] button')].slice(-1) : [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === label);
        const el = own.find(b => !b.closest('.titlebar') && !b.disabled);
        el?.click();
        return !!el;
      }, label, 10_000));
      for (const s of screens) {
        if (s.formats[0] !== null) {
          // The dialog lists exactly these, in this order
          await app.open(s.name, s.ready);
          if (s.name === 'Notes') await app.click([...key.notes].sort((a, z) => z.modified.localeCompare(a.modified))[0].title);
          await clickSave(s.button);
          const offered = await app.saveFormats();
          check(`${s.name} screen: Save offers ${s.formats.join(', ')}`, offered?.join() === s.formats.join(), offered);
          // A click beside the window closed it, and the save was gone without a word
          await app.page.mouse.click(12, 300);
          check(`${s.name} screen: a click beside the Save window leaves it open`, (await app.saveFormats())?.join() === s.formats.join());
          await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        }
        for (const format of s.formats) {
          await app.open(s.name, s.ready);
          if (s.name === 'Notes') await app.click([...key.notes].sort((a, z) => z.modified.localeCompare(a.modified))[0].title);
          const dir = path.join(root, `screen-${s.name.replace(/\W+/g, '-').toLowerCase()}-${format ?? 'default'}`);
          const res = await run(dir, () => clickSave(s.button), format ?? undefined);
          timing(`export from ${s.name} ${format ?? ''}`.trim(), res.ms ?? 0);
          // One file in the format asked for (voicemail: audio and its list; voice memo recordings: their audio)
          const inFormat = format === 'recordings' ? res.files.filter(f => /\.(m4a|qta|qt)$/i.test(f))
            : format ? res.files.filter(f => path.extname(f).slice(1).toLowerCase() === format) : res.files;
          const pdfOk = format !== 'pdf' || inFormat.every(f => pdfStats(path.join(dir, f)).pages > 0);
          ok(`${s.name} screen: Save${format ? ` as ${format}` : ''}`, res, { pass: inFormat.length >= 1 && pdfOk, detail: { files: res.files.slice(0, 5) } });
          await prompts();
          if (s.name === 'Timeline' || s.name === 'Voicemail') {
            const changed = s.name === 'Timeline' ? res.files
              : [res.files.find(f => f.endsWith('Voicemails.csv')), res.files.find(f => f.endsWith('.amr'))];
            await keeps(`${s.name} screen: saving${format ? ` ${format}` : ''} again keeps what's in the folder`, res, changed, () => clickSave(s.button), format ?? undefined,
              s.name === 'Voicemail' ? res.files.length : changed.length); // each voicemail save is a folder of its own
            await prompts();
          }
        }
      }

      // Calls and Web history: only some dates, picked in the Save window
      for (const [name, ready, list, noun] of [['Calls', /\d+ calls?/, key.calls, 'call'], ['Web history', /Most Visited Sites|Browsing Activity/, key.browser_history, 'page visit']]) {
        const days = list.map(x => localDay(x.date)).sort(), from = days[Math.floor(days.length / 3)], to = days[Math.floor(days.length / 2)];
        const want = `${days.filter(d => d >= from && d <= to).length} ${noun}s`;
        await app.open(name, ready);
        let says;
        const res = await run(path.join(root, `some-${noun.replace(' ', '-')}s`), async () => {
          await clickSave('Save');
          await app.saveFormats();
          says = [await app.eval(() => document.querySelector('[data-save-count]')?.innerText)];
          await app.pickDates(from, to, { within: '[role=dialog]' });
          says.push(await app.eval(() => document.querySelector('[data-save-count]')?.innerText));
          return true;
        }, 'csv');
        check(`${name}: the Save window counts all of them, and then those from the dates picked`, says[0] === `All ${list.length} ${noun}s` && says[1]?.startsWith(`${want}, `), says);
        const rows = res.files.map(f => csvRows(path.join(res.dir, f)));
        ok(`${name}: Save saves the ${want} from those dates`, res, { pass: rows.join() === String(parseInt(want, 10)) && res.notice?.text.includes(`Saved ${want}`), detail: { rows, notice: res.notice?.text } });
        await prompts();
      }

      // Voice Memos: Save on Recently Deleted saves only those, in their folder (in-app report
      // OE-245: it saved every recording); Save all every one.
      const gone = withAudio.filter(m => m.is_deleted);
      if (gone.length) {
        await app.open('Voice Memos', /\d+ recordings?/);
        await app.click('Recently Deleted');
        await app.waitForText(/deleted on the iPhone that are still in this backup/, 5_000);
        const dir = path.join(root, 'voice-memos-recently-deleted');
        const res = await run(dir, () => clickSave('Save'), 'recordings');
        const audio = res.files.filter(f => /\.(m4a|qta|qt)$/i.test(f));
        ok('Voice Memos: Save on Recently Deleted saves only those', res, {
          pass: audio.length === gone.length && audio.every(f => f.includes('Recently Deleted/')), detail: { audio },
        });
        await prompts();
        await app.click('All Recordings');
        const all = await run(path.join(root, 'voice-memos-save-all'), () => clickSave('Save all'), 'recordings');
        const every = all.files.filter(f => /\.(m4a|qta|qt)$/i.test(f));
        ok('Voice Memos: Save all saves every recording', all, { pass: every.length === withAudio.length, detail: { every: every.length, want: withAudio.length } });
        await prompts();
      }

      // A day saved from the Timeline is newest first, as a saved chat is. The PDF is the web page, printed
      {
        const perDay = new Map();
        for (const m of noReactions(key.messages)) perDay.set(localDay(m.date), (perDay.get(localDay(m.date)) ?? 0) + 1);
        const day = [...perDay].sort((a, z) => z[1] - a[1])[0][0];
        await app.open('Timeline', /[\d,]+ events/);
        await app.pickDates(day, day);
        const label = await app.waitFor(() => { const b = [...document.querySelectorAll('[data-save-buttons] button')]; return b.length === 1 && /^Save [\d,]+ /.test(b[0].textContent) ? b[0].textContent.trim() : null; }, null, 10_000);
        check('Timeline, on one day: one Save, which says how many', !!label, label);
        const TIMES = { html: /font-size:11px">([^<]+)</g, csv: /^"[^"]+",([^,]+),/gm, txt: /^(\d+:\d+[^·\n]*) · /gm };
        const minutes = said => { const [, h, m, half] = said.match(/(\d+):(\d+)\s*([AP]M)?/i); return (half ? h % 12 + (/p/i.test(half) ? 12 : 0) : +h) * 60 + +m; };
        for (const [format, times] of Object.entries(TIMES)) {
          const res = await run(path.join(root, `timeline-day-${format}`), () => clickSave('Save'), format);
          const at = res.files.length === 1 ? [...fs.readFileSync(path.join(res.dir, res.files[0]), 'utf-8').matchAll(times)].map(m => minutes(m[1])) : [];
          ok(`a day from the Timeline as ${format} is newest first`, res, {
            pass: at.length >= perDay.get(day) && at[0] > at.at(-1) && at.every((t, i) => i === 0 || t <= at[i - 1]), detail: { day, at: at.slice(0, 12) },
          });
          await prompts();
        }
      }

      // People: a person's whole history, in the four core formats (PDF first).
      for (const format of RECORD) {
        await app.open('People', /Most in touch first/);
        await app.click('Theo Navarro');
        await app.waitForText(/Save everything/, 10_000);
        const dir = path.join(root, `people-${format}`);
        const res = await run(dir, 'Save everything', format);
        const page = res.files.filter(f => f.endsWith(`.${format}`) && !f.includes('/'));
        // It names what it saved, kind by kind, never "events"
        const said = res.notice?.text ?? '';
        ok(`People: a person's history as ${format}`, res, {
          pass: page.length === 1 && /^Saved everything with Theo Navarro\n[\d,]+ messages(, | and )/.test(said) && !/events/.test(said),
          detail: { files: res.files.slice(0, 5), said: said.split('\n')[1] },
        });
        await prompts();
      }
      // Only the messages: the chip over the stream, or the same choice in the Save window, which the page follows
      {
        const texts = key.messages.filter(m => m.chat_identifier === '+15035550102' && !m.is_reaction).length;
        const label = n => `Save ${n.toLocaleString('en-US')} messages`;
        await app.open('People', /Most in touch first/);
        await app.click('Theo Navarro');
        await app.waitForText(/Save everything/, 10_000);
        await app.click(`${texts.toLocaleString('en-US')} messages`, { within: '[aria-label=Show]' });
        const says = await app.waitFor(l => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === l) || null, label(texts), 10_000);
        check(`People: with only messages shown, the button says "${label(texts)}"`, !!says);
        await app.click('Everything', { within: '[aria-label=Show]' });
        const dir = path.join(root, 'people-messages');
        const res = await run(dir, async () => {
          await app.click('Save everything');
          await app.saveFormats();
          return app.click(`${texts.toLocaleString('en-US')} messages`, { within: '[role=dialog]' });
        }, 'csv');
        const sheet = res.files.find(f => f.endsWith('.csv') && !f.includes('/'));
        const rows = sheet ? csvRows(path.join(dir, sheet)) : -1;
        ok('People: only the messages, picked in the Save window', res, {
          pass: rows === texts && res.notice.text.startsWith(`Saved ${texts.toLocaleString('en-US')} messages with Theo Navarro`), detail: { rows, texts },
        });
        await prompts();
      }

      // ── Single things, by the circle on each: two cards, the second after another search; two recordings, and one;
      // two voicemails; one picture of a chat; and the one that's open ──
      {
        const tick = (within, words) => app.waitFor(([within, words]) => { const b = [...document.querySelectorAll(within)].find(b => (b.getAttribute('aria-label') ?? '').includes(words)); b?.click(); return !!b || null; }, [within, words], 10_000);
        const search = words => app.page.fill('.titlebar input[type=search]', words);
        const EMPTY = '[data-pick][aria-pressed=false]', letGo = () => app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        await app.open('Address book', /\d+ cards?/);
        const who = ['Karin Lindqvist', 'Theo Navarro'];
        for (const name of who) { await search(name); await tick(EMPTY, `Select ${name}`); }
        const cards = await run(path.join(root, 'picked-cards'), 'Save 2 selected', 'vcf');
        const names = (fs.readFileSync(path.join(cards.dir, cards.files[0]), 'utf-8').match(/^FN:.*$/gm) ?? []).map(l => l.slice(3).trim()).sort();
        ok('Address book: the two cards picked, one of them hidden by the search, and no others', cards, { pass: names.join() === who.join(), detail: { names } });
        await search('');
        await prompts();

        const two = withAudio.filter(m => !m.is_deleted && m.title).slice(0, 2), named = (f, m) => path.basename(f).includes(m.title.replace(/[<>:"/\\|?*]/g, '').slice(0, 12));
        const sound = f => /\.(m4a|qta|caf|wav|aac)$/i.test(f);
        if (two.length === 2) {
          await app.open('Voice Memos', /\d+ recordings?/);
          for (const m of two) await tick(EMPTY, m.title);
          const both = await run(path.join(root, 'picked-memos'), 'Save 2 selected', 'recordings'), sounds = both.files.filter(sound);
          ok('Voice Memos: the two recordings picked, and no others', both, { pass: sounds.length === 2 && two.every(m => sounds.some(f => named(f, m))), detail: { files: both.files } });
          await prompts();
          await tick('[data-pick][aria-pressed=true]', two[1].title);
          const alone = await run(path.join(root, 'picked-memo'), 'Save 1 selected', 'recordings');
          ok('Voice Memos: one recording picked, straight into the folder', alone, { pass: alone.files.filter(sound).length === 1 && alone.files.every(f => !f.includes('/')) && alone.files.some(f => named(f, two[0])), detail: { files: alone.files } });
          await prompts();
        }

        await app.open('Voicemail', /\d+ voicemails?/);
        await app.eval(() => [...document.querySelectorAll('[data-pick]')].slice(0, 2).forEach(b => b.click()));
        const voice = await run(path.join(root, 'picked-voicemails'), 'Save 2 selected');
        ok('Voicemail: the two picked, and no others', voice, { pass: voice.files.filter(f => /\.(mp3|amr)$/i.test(f) && !/Original/.test(f)).length <= 2 && /^Saved 2 voicemails/.test(voice.notice?.text ?? ''), detail: { files: voice.files } });
        await prompts();

        await app.open('Messages', /\d+ conversations/);
        await app.click('Karin Lindqvist');
        await app.click('Media', { within: '[aria-label=Show]' });
        await tick(EMPTY, 'Select Photo');
        const one = await run(path.join(root, 'picked-picture'), 'Save 1 selected');
        ok('a picture of a chat, picked in its Media', one, { pass: one.files.length === 1 && one.files[0].startsWith('Karin Lindqvist media/'), detail: { files: one.files } });
        await prompts();
        await letGo();
        // Opened: Save is in place of "Open in another app", and says how it went there, as the notice is behind the picture
        await app.eval(() => document.querySelector('[data-list-item] button:not([data-pick])').click());
        await app.waitFor(() => document.querySelector('[role=dialog] img') || null, null, 15_000);
        const offers = await app.eval(() => [...document.querySelectorAll('[role=dialog] button')].map(b => b.textContent.trim()).filter(Boolean));
        check('an opened picture has Save, and no other app', offers.join() === 'Show in chat,Save', offers);
        const inPicture = () => app.eval(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Save'); b?.click(); return !!b; });
        const opened = await run(path.join(root, 'opened-picture'), inPicture);
        ok('the picture that is open, alone', opened, { pass: opened.files.length === 1 && opened.files[0].startsWith('Karin Lindqvist media/'), detail: { files: opened.files } });
        const said = await app.waitFor(() => document.querySelector('[role=dialog] [role=status]')?.textContent || null, null, 5_000);
        check('which it says on the picture', said === 'Saved 1 file from Karin Lindqvist', said);
        await letGo();
        await prompts();
      }

      // Only the pictures of one person, or of a group: with the photos shown, the Save window opens on them
      {
        const THEO = '+15035550102';
        const shows = label => app.waitFor(l => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === l && !b.disabled) || null, label, 10_000);
        const picked = () => app.eval(() => ({
          format: document.querySelector('[role=dialog] input[name=save-format]:checked')?.value,
          what: document.querySelector('[role=dialog] [role=radio][aria-checked=true]')?.textContent.trim(),
          title: document.querySelector('#save-dialog-title')?.innerText.trim(),
        }));
        const inDialog = words => app.click(words, { within: '[role=dialog]' });
        const pictures = (res, name, n, missing = 0) => ({
          pass: res.files.length === n && res.files.every(f => path.posix.dirname(f) === `${name} photos and videos` && path.basename(f).startsWith(`${name} 20`))
            && res.notice?.text.startsWith(`Saved ${n} photo${n === 1 ? '' : 's'}\nFrom ${name}${missing ? ` · ${missing} not in this backup` : ''}`),
          detail: { want: n, names: res.files.slice(0, 4), said: res.notice?.text },
        });
        const theirs = key.messages.filter(m => m.chat_identifier === THEO && m.attachment);
        await app.open('People', /Most in touch first/);
        await app.click('Theo Navarro');
        await shows('Save everything');
        await app.click(`${theirs.length} photos`, { within: '[aria-label=Show]' });
        await shows(`Save ${theirs.length} photos`);
        await app.click(`Save ${theirs.length} photos`);
        const formats = await app.saveFormats();
        const opens = await picked();
        check('People: with photos shown, the Save window opens on photos and videos only', formats.join() === [...RECORD, 'pictures'].join()
          && opens.format === 'pictures' && opens.title === 'Save photos and videos with Theo Navarro', { formats, opens });
        await app.page.screenshot({ path: path.join(out, 'exports-people-pictures.png') }).catch(() => {});
        // What to save and the format go together, both ways
        await inDialog('Everything');
        const everything = await picked();
        await app.eval(() => document.querySelector('[role=dialog] input[value=csv]').click());
        await inDialog(`${theirs.length} photos`);
        const photos = await picked();
        await inDialog('Everything');
        const back = await picked();
        const calls = await app.eval(() => [...document.querySelectorAll('[role=dialog] [role=radio]')].map(b => b.textContent.trim()).find(t => / calls?$/.test(t)));
        await inDialog(calls);
        await app.eval(() => document.querySelector('[role=dialog] input[value=pictures]').click());
        const notCalls = await picked();
        check('People: picking photos there picks that format, and leaving them goes back to the document picked before', everything.format === 'pdf'
          && photos.format === 'pictures' && back.format === 'csv' && notCalls.format === 'pictures' && notCalls.what === `${theirs.length} photos`, { everything, photos, back, calls, notCalls });
        await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        const save = () => app.eval(() => {
          const el = [...document.querySelectorAll('button')].find(b => /^Save [\d,]+ photos?$/.test(b.textContent.trim()) && !b.disabled);
          el?.click();
          return !!el;
        });
        const res = await run(path.join(root, 'people-pictures'), save, 'pictures');
        ok(`People: only the ${theirs.length} photos with Theo, no texts`, res, pictures(res, 'Theo Navarro', theirs.length));
        await prompts();
        // Only those from the dates on screen
        const days = theirs.map(m => localDay(m.date)).sort();
        const some = days.filter(d => d >= days[1] && d <= days.at(-2)).length;
        await app.pickDates(days[1], days.at(-2));
        await shows(`Save ${some} photos`);
        const dated = await run(path.join(root, 'people-pictures-dates'), save, 'pictures');
        ok(`People: only the ${some} photos from the dates on screen`, dated, pictures(dated, 'Theo Navarro', some));
        await prompts();
        // Someone who writes on WhatsApp as well, with photos there; and a WhatsApp group, one of whose photos isn't in the backup
        for (const chat of (waKey?.chats ?? []).filter(c => c.contact || c.type === 'group')) {
          const sent = waKey.messages.filter(m => m.chat === chat.chat && m.kind === 'image');
          const there = sent.filter(m => m.attachment.available).length;
          if (there === 0) continue;
          await app.open('People', /Most in touch first/);
          await app.click(chat.name);
          await app.waitForText(/Search (everything between you|this group)/, 10_000);
          await app.click(`${there} photo`, { within: '[aria-label=Show]' });
          await shows(`Save ${there} ${there === 1 ? 'photo' : 'photos'}`);
          const wa = await run(path.join(root, `people-pictures-${chat.chat}`), save, 'pictures');
          const more = key.messages.filter(m => m.chat_identifier === chat.handle && m.attachment).length;
          ok(`People: the ${there + more} photos of ${chat.type === 'group' ? 'the WhatsApp group' : 'someone on both apps,'} ${chat.name}`, wa,
            pictures(wa, chat.name.replace(/[<>:"/\\|?*]/g, ' ').trim(), there + more, sent.length - there));
          await prompts();
        }
      }

      // Photos: Save on All Photos asks for the original files or JPEGs, and where to put them. (maren has no HEIC
      // photos: python/tests/test_photo_save_as_jpeg.py checks the JPEGs.)
      await app.open('Photos', PHOTOS_HEADER);
      // "Save 170 photos", "Save 17 favorites"
      const saveShown = () => app.eval(() => {
        const el = [...document.querySelectorAll('button')].find(b => /^Save [\d,]+ /.test(b.textContent.trim()) && !b.disabled);
        el?.click();
        return !!el;
      });
      const isMedia = f => /\.(jpe?g|heic|png|mov|mp4|gif)$/i.test(f);
      // One folder, named for what's in it, with nothing but the photos in it
      const inOneFolder = (res, name) => {
        const folders = [...new Set(res.files.map(f => path.posix.dirname(f)))];
        return folders.length === 1 && name.test(folders[0]) && (res.notice?.text ?? '').includes(`“${folders[0]}”`);
      };
      const albumsOf = p => (p.trashed ? [] : p.albums), albums = [...new Set(key.photos.flatMap(albumsOf))];
      {
        await saveShown();
        const formats = await app.saveFormats();
        const folders = await app.waitFor(n => { const s = document.querySelector('[role=dialog] select'); return s?.options.length === n ? { value: s.value, options: [...s.options].map(o => o.textContent) } : null; }, albums.length ? 3 : 2, 10_000);
        check('Photos: saving all of them asks for originals or JPEGs, and how to put them in folders, one folder first', formats?.join() === 'originals,jpeg' && folders?.value === 'one'
          && folders.options.join() === ['One folder', ...(albums.length ? ['A folder for each album'] : []), 'Folders by year and month'].join(), { formats, folders });
        await app.page.screenshot({ path: path.join(out, 'exports-photos-save.png') }).catch(() => {});
        await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      }
      if (albums.length) {
        const shown = key.photos.filter(p => !p.trashed), want = shown.reduce((n, p) => n + Math.max(1, p.albums.length), 0), several = shown.filter(p => p.albums.length > 1).length;
        const res = await run(path.join(root, 'photos-by-album'), saveShown, 'only', { timeoutMs: 600_000, folders: 'album' });
        const media = res.files.filter(isMedia), found = [...new Set(media.map(f => path.posix.dirname(f)))].sort();
        const wanted = [...albums, ...(shown.some(p => p.albums.length === 0) ? ['Not in an album'] : [])].map(a => `Photos by album/${a}`).sort();
        ok('Photos: a folder for each album, and a photo in two albums is in both', res, {
          pass: media.length === want && found.join() === wanted.join() && res.notice?.text.includes('with a folder for each album')
            && (several === 0 || res.notice.text.includes(`${several} in more than one album`)), detail: { media: media.length, want, found, wanted, several },
        });
        await prompts();
      }
      {
        const res = await run(path.join(root, 'photos-by-month'), saveShown, 'only', { timeoutMs: 600_000, folders: 'month' });
        const media = res.files.filter(isMedia);
        ok('Photos: in folders by year and month', res, {
          pass: media.length === key.photos.length && media.every(f => /^(\d{4}\/\d\d|Unknown Date)\/[^/]+$/.test(f)), detail: { media: media.length, first: media[0] },
        });
        await prompts();
        // One folder, into that: it goes on as it was, as the library would be there twice
        const on = await run(path.join(root, 'photos-by-month'), saveShown, 'only', { timeoutMs: 600_000, folders: 'one', keep: true });
        check('Photos: one folder, into a folder that has them by month: nothing is saved twice, and it says so', on.files.length === res.files.length
          && /as an earlier save put them/.test(on.notice?.text ?? ''), { files: on.files.length, was: res.files.length, says: on.notice?.text });
        await prompts();
      }
      {
        const dir = path.join(root, 'photos-save-all');
        const res = await run(dir, saveShown, 'only', { timeoutMs: 600_000, folders: 'one' });
        const media = res.files.filter(isMedia);
        ok('Photos: Save on All Photos, in one folder', res, { pass: media.length === key.photos.length && inOneFolder(res, /^Photos$/), detail: { media: media.length, first: media[0] } });
        await prompts();
        // Only the changed one is saved again, beside it; the rest are there already
        await keeps("Photos: saving again keeps what's in the folder and copies only what's missing", res, [media[0]], saveShown, 'only', 1, { timeoutMs: 600_000 });
      }
      // Photos: only the ones picked (OE-193, OE-195). Select, click the first, Shift-click the third.
      {
        await app.click('Select');
        await app.waitForText(/Shift-click selects every one in between/, 5_000);
        const tiles = await app.eval(() => {
          const at = place => document.querySelector(`[data-photo][aria-posinset="${place}"]`);
          if (!at(3)) return document.querySelectorAll('[data-photo]').length;
          at(1).click();
          at(3).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
          return 3;
        });
        const bar = await app.waitForText(/3 (photos|videos)[^\n]* selected|\d+ photos? and \d+ videos? selected/, 5_000);
        check('Photos: Select, a click and a Shift-click pick 3', tiles === 3 && !!bar, { tiles });
        const dir = path.join(root, 'photos-picked');
        const res = await run(dir, 'Save 3 selected', 'only', { timeoutMs: 120_000 });
        const media = res.files.filter(isMedia);
        // None of the three is a HEIC, so there's nothing to choose: it goes straight to the folder
        ok('Photos: Save 3 selected saves just those 3, in one folder', res,
          { pass: media.length === 3 && res.saved === 'no dialog' && inOneFolder(res, /^Selected (photos|videos|photos and videos), /), detail: { files: res.files, saved: res.saved, says: res.notice?.text } });
        // The notice's button opens that folder (recorded here, not opened)
        await app.app.evaluate(({ shell }) => {
          globalThis.__openPath = shell.openPath;
          shell.openPath = async p => { globalThis.__opened.push(['path', p]); return ''; };
        });
        await app.eval(() => [...document.querySelectorAll('[data-save-notice] button')].find(b => b.textContent.trim() === 'Show in folder')?.click());
        await sleep(300);
        const shown = (await app.opened()).filter(([how]) => how === 'path').map(([, p]) => p);
        await app.app.evaluate(({ shell }) => { shell.openPath = globalThis.__openPath; });
        check('Photos: Show in folder opens the folder they are in', shown.length === 1 && media.length > 0
          && path.resolve(shown[0]) === path.resolve(dir, path.dirname(media[0])), shown);
        await prompts();
        const again = await run(dir, 'Save 3 selected', 'only', { timeoutMs: 120_000, keep: true });
        check('Photos: saving them again copies nothing and says they were there',
          /3 were already in that folder/.test(again.notice?.text ?? '') && again.files.length === res.files.length,
          { notice: again.notice?.text?.split('\n').slice(0, 2), files: [res.files.length, again.files.length] });
        await prompts();
        await app.click('Cancel');
      }
      // Photos: only those from some dates. From the 11th photo's day to the 31st's, in this computer's time zone.
      {
        const shown = key.photos.filter(p => !p.trashed);
        const days = shown.map(p => localDay(p.date)).sort();
        const [from, to] = [days[10], days[30]];
        const want = days.filter(d => d >= from && d <= to).length;
        await app.pickDates(from, to);
        const header = await app.waitForText(new RegExp(`\\b${want.toLocaleString('en-US')} (?:photos?|videos?)[a-z ]* from these dates`), 15_000);
        const count = num((await app.text()).match(PHOTOS_HEADER)?.[1]);
        check(`Photos: ${from} to ${to} shows its ${want}`, !!header && count === want, { count, want });
        const dir = path.join(root, 'photos-dates');
        const res = await run(dir, saveShown, 'only', { timeoutMs: 300_000 });
        const media = res.files.filter(isMedia);
        ok('Photos: Save saves the photos from those dates, in one folder', res, {
          pass: media.length === want && /^Saved photos and videos from /.test(res.notice?.text ?? '') && inOneFolder(res, /^(Photos|Photos and videos), .+ to .+/),
          detail: { media: media.length, want, first: media[0] },
        });
        await prompts();
        await app.click('Any date');
        await app.waitFor(() => { const line = document.querySelector('header h1')?.nextSibling?.textContent; return !!line && !/these dates/.test(line) || null; }, null, 15_000);
      }
      // Photos: an album, into a place that already has a folder of that name with something else in it,
      // then the same album again, which finds the folder it made and adds nothing.
      {
        const album = [...new Set(key.photos.flatMap(p => p.albums))].sort()[0];
        const want = key.photos.filter(p => !p.trashed && p.albums.includes(album)).length;
        await app.page.click(`nav button[title="${album}"]`);
        const named = await app.waitFor(([album, want]) => {
          const line = document.querySelector('header h1')?.nextSibling?.textContent ?? '';
          return line.startsWith(`${album}: ${want} `) && /^(photos?|videos?|photos and videos)$/.test(line.slice(`${album}: ${want} `.length)) ? line : null;
        }, [album, want], 15_000);
        check(`Photos: with the album "${album}" open, the title line names it`, !!named,
          await app.eval(() => document.querySelector('header h1')?.nextSibling?.textContent));
        const dir = path.join(root, 'photos-album');
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(path.join(dir, album), { recursive: true });
        fs.writeFileSync(path.join(dir, album, 'mine.txt'), "the person's own");
        const res = await run(dir, saveShown, 'only', { timeoutMs: 300_000, keep: true });
        const media = res.files.filter(isMedia);
        ok(`Photos: the album "${album}" gets a folder of its own beside one of that name`, res,
          { pass: media.length === want && media.every(f => path.posix.dirname(f) === `${album} (2)`), detail: { media: media.length, want, first: media[0] } });
        await prompts();
        const again = await run(dir, saveShown, 'only', { timeoutMs: 300_000, keep: true });
        check('Photos: saving that album again adds nothing', again.files.length === res.files.length
          && new RegExp(`${want} (was|were) already in that folder`).test(again.notice?.text ?? ''), again.notice?.text);
        await prompts();
      }

      // Recovered messages, when the scan finds any.
      await app.open('Recover deleted messages', /Look for deleted messages/);
      await app.click('Look for deleted messages');
      await app.waitForText(/Nothing to recover|Pick a conversation|recovered|found/, 120_000);
      if (!/Nothing to recover/.test(await app.text())) {
        for (const format of RECORD) {
          const dir = path.join(root, `recovered-${format}`);
          const res = await run(dir, () => app.eval(() => {
            const el = [...document.querySelectorAll('button')].find(b => /^Save/.test(b.textContent.trim()) && !b.closest('.titlebar'));
            el?.click();
            return !!el;
          }), format);
          const one = res.files.length === 1 && res.files[0] === `recovered_messages.${format}`;
          ok(`recovered messages as ${format}`, res, { pass: one, detail: { files: res.files } });
        }
      } else {
        check('recovered messages: nothing to recover in this backup, so nothing to save', true);
      }

      // Until a folder is chosen nothing says it's saving: the button keeps its words, and the
      // corner where "Saved" comes up says to choose.
      {
        await app.open('Calls', /\d+ calls?/);
        const dir = path.join(root, 'choosing');
        fs.mkdirSync(dir, { recursive: true });
        await app.app.evaluate(({ dialog }, dir) => {
          dialog.showOpenDialog = () => new Promise(resolve => { globalThis.__choose = () => resolve({ canceled: false, filePaths: [dir] }); });
        }, dir);
        await app.clearNotices();
        await app.trackNotices();
        await clickSave('Save');
        await app.saveAs('csv');
        const waiting = await app.waitFor(() => document.querySelector('[data-saving=choosing]')?.innerText ?? null, null, 10_000);
        const buttons = await app.eval(() => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^Sav/.test(t)));
        await app.app.evaluate(() => globalThis.__choose());
        const { notice } = await app.waitNotice(30_000);
        check('while a folder is being chosen, it says to choose one and nothing says "Saving…"', /Choose where to save/.test(waiting ?? '')
          && buttons.includes('Save') && !buttons.some(t => /Saving/.test(t)) && /^Saved/.test(notice?.text ?? ''), { waiting, buttons, notice: notice?.text });
        check('and the card goes once one is chosen', !(await app.eval(() => document.querySelector('[data-saving=choosing]'))));
        await prompts();
      }

      // A cancelled folder picker saves nothing and says nothing alarming.
      await app.open('Notes', /\d+ notes?/);
      await app.cancelDialogs();
      await app.clearNotices();
      await app.trackNotices();
      await app.click('Save note');
      await app.saveAs('txt');
      await sleep(1500);
      const notices = await app.eval(() => window.__seenNotices);
      check('cancelling the folder picker shows no error', !notices.some(n => n.kind === 'alert'), notices);

      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
      for (const keep of ['conversation-pdf', 'bulk-merged']) {
        if (fs.existsSync(path.join(root, keep))) fs.cpSync(path.join(root, keep), path.join(out, 'exports', keep), { recursive: true });
      }
    } finally {
      await app.close();
    }
  },
};
