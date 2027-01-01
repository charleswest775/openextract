// Every way to save data out of a backup: each kind and format on "Save to this computer", and
// the Save buttons on each screen (conversation, bulk, notes, address book, people, timeline,
// calls, voicemail, photos, web history, recovered messages, and Podcasts, Voice Memos and
// Calendar when the backup has them). Files are checked for count and
// format, not just existence.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, csvRows, launch, localDay, looksValid, num, pdfStats, sleep, timing } from '../harness.mjs';

// Every kind on "Save to this computer" (ExportPanel's KINDS) with every format it offers, in
// the order its dialog lists them: the kind's own format first, then PDF, web page, spreadsheet,
// plain text (scripts/save-formats.test.mjs). scripts/e2e-coverage.test.mjs fails if ExportPanel
// gains a kind or format missing here.
export const PANEL_EXPORTS = {
  messages: ['pdf', 'html', 'csv', 'txt'],
  whatsapp: ['pdf', 'html', 'csv', 'txt'],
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
      let onScreen = null;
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
          // The price step was this run's ask, so "Looks right" leads to the share card. Its links are
          // recorded, not opened (App.opened()).
          if (!shareCard) {
            await app.eval(() => [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === 'Looks right')?.click());
            const card = await app.waitFor(() => {
              const box = [...document.querySelectorAll('.fixed [role=status]')].find(x => /Know someone who needs this/.test(x.textContent));
              return box ? [...box.querySelectorAll('[role=group] button')].map(b => b.textContent.trim()) : null;
            }, null, 5_000);
            await app.opened();
            for (const name of ['Facebook', 'WhatsApp', 'X', 'Reddit']) {
              await app.eval(n => [...document.querySelectorAll('.fixed button')].find(b => b.textContent.trim() === n)?.click(), name);
            }
            await sleep(300);
            shareCard = { buttons: card, links: (await app.opened()).map(([, url]) => url) };
          }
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
          if (kind === 'messages') { pass = files.filter(f => ext(f) === format).length === key.conversations.length; detail = { want: key.conversations.length }; }
          if (kind === 'whatsapp') {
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
          if (format === 'pdf') { const stats = files.map(f => pdfStats(path.join(dir, f))); pass = pass && stats.every(s => s.header && s.pages > 0); }
          ok(`Save panel: ${kind} as ${format}`, res, { pass, detail });
          await prompts();
        }
      }
      // ── Save to this computer: a data bundle (docs/BUNDLE.md) ──
      {
        await app.open('Save to this computer', /Copy what's in this backup/);
        const dir = path.join(root, 'panel-bundle');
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
      check('"Looks right" leads to the share card, whose links hold only the site\'s address',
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
        check('Save conversation offers PDF, web page, spreadsheet, plain text, PDF picked', offered?.join() === RECORD.join() && picked === 'pdf', { offered, picked });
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
        const count = id => key.messages.filter(m => m.chat_identifier === id && inDates(m)).length;
        const whole = key.messages.filter(m => m.chat_identifier === KARIN).length;
        const want = count(KARIN);
        // How many messages a saved file holds; a PDF's are only in the notice
        const held = file => file.endsWith('.csv') ? csvRows(file) : file.endsWith('.txt') ? textRecords(file)
          : file.endsWith('.html') ? (fs.readFileSync(file, 'utf-8').match(/<div class="msg /g) || []).length : null;
        const pages = res => res.files.filter(f => !f.includes('/')).map(f => path.join(res.dir, f));
        const saved = (res, n) => {
          const held_ = pages(res).map(held);
          return { pass: new RegExp(`\\b${n} (?:WhatsApp )?messages?\\b`).test(res.notice?.text ?? '') && (held_.includes(null) || held_.reduce((a, x) => a + x, 0) === n), detail: { want: n, held: held_ } };
        };
        const button = re => () => app.eval(src => {
          const el = [...document.querySelectorAll('button')].find(b => new RegExp(src).test(b.textContent.trim()) && !b.disabled);
          el?.click();
          return !!el;
        }, re.source);
        const dialogSays = async open => {
          await open();
          await app.saveFormats();
          const says = await app.eval(() => document.querySelector('[role=dialog]')?.innerText ?? '');
          await app.eval(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
          return says;
        };

        await app.open('Messages', /\d+ conversations/);
        await app.click('Karin Lindqvist');
        await sleep(1000);
        const wholeSays = await dialogSays(button(/^Save conversation$/));
        check('with no dates, the Save dialog says it saves everything, and where to set some',
          wholeSays.includes(`All ${whole} messages.`) && /set them under Filter/.test(wholeSays), wholeSays.slice(-200));
        await app.click('Filter');
        await app.pickDates(from, to);
        const these = button(new RegExp(`^Save ${want} messages$`));
        await app.waitFor(n => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === `Save ${n} messages`) || null, want, 15_000);
        const says = await dialogSays(these);
        check('the Save dialog says how many messages, and from which dates', says.includes(`${want} messages from Jan 1, 2026 to Mar 31, 2026`), says.slice(-200));
        for (const format of RECORD) {
          const res = await run(path.join(root, `dates-${format}`), these, format);
          ok(`a conversation's ${want} messages from January to March as ${format}`, res, saved(res, want));
          await prompts();
        }
        const all = await run(path.join(root, 'dates-all'), 'Save all', 'csv');
        ok(`Save all saves all ${whole} of them, whatever the dates`, all, saved(all, whole));
        await prompts();

        await app.click('Select');
        await sleep(300);
        for (const n of ['Karin Lindqvist', 'Theo Navarro']) await app.click(n);
        await sleep(300);
        const both = want + count(THEO);
        const picked = button(/^Save 2 conversations$/);
        const bothSay = await dialogSays(picked);
        check('the Save dialog says how many messages the picked conversations have from those dates', bothSay.includes(`${both.toLocaleString('en-US')} messages from Jan 1, 2026 to Mar 31, 2026`), bothSay.slice(-300));
        for (const [format, mode] of [['csv', 'separate'], ['txt', 'merged'], ['html', 'merged'], ['pdf', 'separate']]) {
          const res = await run(path.join(root, `dates-bulk-${format}-${mode}`), picked, format, { mode });
          ok(`2 conversations' ${both} messages from those dates as ${format}, ${mode}`, res, saved(res, both));
          await prompts();
        }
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
        // Only with voice memos, and with calendar events (from All calendars: every calendar)
        ...(memos.length ? [{ name: 'Voice Memos', ready: /\d+ recordings?/, button: 'Save', formats: withAudio.length ? ['recordings', 'csv'] : ['csv'] }] : []),
        ...(events.length ? [{ name: 'Calendar', ready: /\d+ events?/, button: 'Save', formats: ['ics', 'csv'] }] : []),
      ];
      // Waits for the button: a screen's Save can turn up or be enabled after its ready text
      const clickSave = async label => !!(await app.waitFor(label => {
        const el = [...document.querySelectorAll('button')].filter(b => !b.closest('.titlebar') && !b.disabled).find(b => b.textContent.trim() === label);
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
        const all = await run(path.join(root, 'voice-memos-save-all'), () => clickSave('Save all'), 'recordings');
        const every = all.files.filter(f => /\.(m4a|qta|qt)$/i.test(f));
        ok('Voice Memos: Save all saves every recording', all, { pass: every.length === withAudio.length, detail: { every: every.length, want: withAudio.length } });
        await prompts();
      }

      // People: a person's whole history, in the four core formats (PDF first).
      for (const format of RECORD) {
        await app.open('People', /Most in touch first/);
        await app.click('Theo Navarro');
        await app.waitForText(/Save everything/, 10_000);
        const dir = path.join(root, `people-${format}`);
        const res = await run(dir, 'Save everything', format);
        const page = res.files.filter(f => f.endsWith(`.${format}`) && !f.includes('/'));
        ok(`People: a person's history as ${format}`, res, { pass: page.length === 1, detail: { files: res.files.slice(0, 5) } });
        await prompts();
      }

      // Photos: Save on All Photos copies the originals, the first of its two choices. (maren has no HEIC
      // photos: python/tests/test_photo_save_as_jpeg.py checks the JPEGs.)
      await app.open('Photos', /in this backup/);
      {
        const dir = path.join(root, 'photos-save-all');
        const res = await run(dir, 'Save', 'only', { timeoutMs: 600_000 });
        const media = res.files.filter(f => /\.(jpe?g|heic|png|mov|mp4|gif)$/i.test(f));
        ok('Photos: Save on All Photos', res, { pass: media.length === key.photos.length && res.saved !== 'no dialog', detail: { media: media.length, saved: res.saved } });
        await prompts();
        // Only the changed one is saved again, beside it; the rest are there already
        await keeps("Photos: saving again keeps what's in the folder and copies only what's missing", res, [media[0]], 'Save', 'only', 1, { timeoutMs: 600_000 });
      }
      // Photos: only the ones picked (OE-193, OE-195). Select, click the first, Shift-click the third.
      {
        await app.click('Select');
        await app.waitForText(/Shift-click selects every one in between/, 5_000);
        const tiles = await app.eval(() => {
          const t = [...document.querySelectorAll('div.grid .aspect-square')];
          if (t.length < 3) return t.length;
          t[0].click();
          t[2].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
          return t.length;
        });
        const bar = await app.waitForText(/3 (photos|videos)[^\n]* selected|\d+ photos? and \d+ videos? selected/, 5_000);
        check('Photos: Select, a click and a Shift-click pick 3', tiles >= 3 && !!bar, { tiles });
        const dir = path.join(root, 'photos-picked');
        const res = await run(dir, 'Save 3 selected', 'only', { timeoutMs: 120_000 });
        const media = res.files.filter(f => /\.(jpe?g|heic|png|mov|mp4|gif)$/i.test(f));
        // None of the three is a HEIC, so there's nothing to choose: it goes straight to the folder
        ok('Photos: Save 3 selected saves just those 3', res, { pass: media.length === 3 && res.saved === 'no dialog', detail: { media: media.length, saved: res.saved } });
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
        const header = await app.waitForText(new RegExp(`\\b${want.toLocaleString('en-US')} photos? (?:and videos|or video) from these dates`), 15_000);
        const count = num((await app.text()).match(/([\d,]+) photos? (?:and videos|or video) from these dates/)?.[1]);
        check(`Photos: ${from} to ${to} shows its ${want}`, !!header && count === want, { count, want });
        const dir = path.join(root, 'photos-dates');
        const res = await run(dir, 'Save these', 'only', { timeoutMs: 300_000 });
        const media = res.files.filter(f => /\.(jpe?g|heic|png|mov|mp4|gif)$/i.test(f));
        ok('Photos: Save these saves the photos from those dates', res,
          { pass: media.length === want && /^Saved photos and videos from /.test(res.notice?.text ?? ''), detail: { media: media.length, want } });
        await prompts();
        await app.click('Any date');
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
