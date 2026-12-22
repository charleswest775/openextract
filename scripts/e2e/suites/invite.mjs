// "Invite friends and family" on the backup's home page, in the running app: the people come
// from the backup's address book, and each invite is a draft handed to the email app (recorded
// by the harness, so nothing opens on the tester's screen) or, on a Mac, to Messages. The
// clipboard is stood in for too, so a run never replaces what the tester copied.
import { check, launch } from '../harness.mjs';

export default {
  name: 'invite',
  about: 'inviting people from the address book: who is listed, and the drafts that open',
  needs: ['maren-encrypted'],
  async run({ target, backups, out }) {
    const b = backups['maren-encrypted'];
    const app = await launch(target);
    const mac = process.platform === 'darwin';
    const shot = name => app.page.screenshot({ path: `${out}/invite-${name}.png` }).catch(() => {});
    const copied = () => app.app.evaluate(() => globalThis.__copied.splice(0));
    const rows = () => app.eval(() => [...document.querySelectorAll('[role=dialog] li')].map(li => li.innerText));
    const pick = name => app.eval(n => {
      const li = [...document.querySelectorAll('[role=dialog] li')].find(x => x.innerText.includes(n));
      li?.querySelector('input[type=checkbox]')?.click();
      return !!li;
    }, name);
    try {
      await app.app.evaluate(({ clipboard }) => {
        globalThis.__copied = [];
        clipboard.writeText = text => { globalThis.__copied.push(text); };
      });
      const r = await app.openBackup(b.dir, b.password);
      if (!check('backup opens', r.opened, r)) return;
      const cards = (await app.api('call', 'list_contacts', { udid: b.expected.udid })).value?.data?.contacts ?? [];
      const reachable = cards.filter(c => (c.first_name || c.last_name) && (c.emails.length || c.phones.length));
      const names = new Set(reachable.map(c => `${c.first_name} ${c.last_name}`.trim().toLowerCase()));
      const mailed = reachable.filter(c => c.emails.length && c.first_name).slice(0, 2);
      const phoned = reachable.find(c => !c.emails.length && c.first_name);
      if (!check('the backup has people to invite by email and by phone', mailed.length === 2 && !!phoned)) return;

      await app.homeTiles();
      check('the invite opens from the home page', await app.click('Invite friends and family')
        && !!(await app.waitFor(() => document.querySelectorAll('[role=dialog] li').length > 0, null, 15_000)));
      const listed = await rows();
      check(`it lists the ${names.size} people with a name and a way to reach them`, listed.length === names.size, listed.length);
      check('nobody is picked for you', await app.eval(() => !document.querySelector('[role=dialog] input:checked')));
      for (const c of [...mailed, phoned]) await pick(c.display_name);
      await shot('who');
      check('Next shows the note', await app.click('Next', { within: '[role=dialog]' }) && !!(await app.waitForText(/change anything you like/, 5_000)));

      await app.opened();
      await app.click(`Open email: ${mailed[0].display_name}`);
      check('which email you use is asked before anything opens', !!(await app.waitForText(/First pick which email you use/, 5_000)) && (await app.opened()).length === 0);
      for (const [service, start] of [['Gmail', 'https://mail.google.com/mail/?view=cm&'], ['Outlook.com', 'https://outlook.live.com/mail/0/deeplink/compose?mailtouri='], ['Yahoo', 'https://compose.mail.yahoo.com/?to=']]) {
        await app.click(service, { within: '[role=dialog]' });
        await app.click(`Open email: ${mailed[0].display_name}`);
        await app.waitForText(new RegExp(`open in your browser, in ${service}`), 5_000);
        const urls = (await app.opened()).map(c => c[1]);
        check(`${service} opens in the browser, filled in`, urls.length === 1 && urls[0].startsWith(start) && decodeURIComponent(decodeURIComponent(urls[0])).includes(`Hi ${mailed[0].first_name},`), urls);
        if (service === 'Gmail') await shot('gmail');
      }

      await app.click('My email app', { within: '[role=dialog]' });
      await app.click(`Open email: ${mailed[0].display_name}`);
      await app.waitForText(/The email is open in your email app/, 5_000);
      const [one] = (await app.opened()).map(c => c[1]);
      check('an email opens as a draft to that person, by name', one?.startsWith(`mailto:${mailed[0].emails[0]}?subject=`)
        && decodeURIComponent(one).includes(`body=Hi ${mailed[0].first_name},`) && decodeURIComponent(one).endsWith('https://www.openextract.app'), one);

      await app.click('Open one email to all 2');
      await app.waitFor(() => document.querySelectorAll('[role=dialog] li [aria-label=Done]').length === 2, null, 5_000);
      const [all] = (await app.opened()).map(c => c[1]);
      check('one email to all hides everyone in Bcc', all?.startsWith(`mailto:?bcc=${mailed.map(c => c.emails[0]).join(',')}&subject=`), all);

      await copied();
      await app.click(`${mac ? 'Open text' : 'Copy for a text'}: ${phoned.display_name}`);
      await app.waitForText(mac ? /The text is open in Messages/ : /Paste it into a text to/, 5_000);
      const texts = (await app.opened()).map(c => c[1]);
      const [note] = await copied();
      check(mac ? 'a text is handed to Messages, with the note copied too' : 'the note is copied for a text',
        note?.startsWith(`Hi ${phoned.first_name},`) && (mac ? texts.length === 1 && /^sms:\+?\d+&body=Hi/.test(texts[0]) : texts.length === 0), { texts, note });
      await shot('note');
      check('Done closes it', await app.click('Done', { within: '[role=dialog]' }) && !!(await app.waitFor(() => !document.querySelector('[role=dialog]'), null, 5_000)));
      check('no errors in the window', app.seriousErrors().length === 0, app.seriousErrors());
    } finally {
      await app.close();
    }
  },
};
