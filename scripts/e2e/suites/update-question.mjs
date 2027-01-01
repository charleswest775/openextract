// "Keep OpenExtract up to date?": asked right after a save that worked and at no other time, and
// never together with another card (src/lib/updateQuestion.ts). One person over four starts of the
// app, with everything that comes up in the corner written down as it happens.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { check, launch, sleep } from '../harness.mjs';

/** Keeps window.__cards: what's on screen of the notices and cards, each time that changes. */
function watchCards() {
  const kind = text => (/Keep OpenExtract up to date\?/.test(text) ? 'updates' : /Did that come out right\?/.test(text) ? 'check'
    : /Know someone who needs this\?/.test(text) ? 'share' : /Pay \$5/.test(text) ? 'pay' : /^Saved/.test(text.trim()) ? 'saved' : text.slice(0, 40));
  window.__cards = [[]];
  const look = () => {
    const now = [...document.querySelectorAll('.save-notices > *, .notice-stack > *')]
      .filter(x => x.checkVisibility({ visibilityProperty: true })).map(x => kind(x.innerText));
    if (now.join() !== window.__cards.at(-1).join()) window.__cards.push(now);
  };
  setInterval(look, 20);
}

export default {
  name: 'update-question',
  about: '"Keep OpenExtract up to date?" after a save, one card at a time, and when it asks again',
  needs: ['maren-plain'],
  async run({ target, backups, scratch, out }) {
    const b = backups['maren-plain'];
    let app, profile, saves = 0;
    const stateFile = () => path.join(profile, 'openextract-state.json');
    const seen = []; // window.__cards of each start
    /** Starts the app, with what an earlier start left (`change`d first). */
    const start = async change => {
      if (change) fs.writeFileSync(stateFile(), JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFile(), 'utf-8')), ...change }));
      app = await launch(target, { profile, asksAboutUpdates: true });
      profile = app.profile;
      await app.eval(watchCards);
    };
    const stop = async () => { seen.push(...await app.eval(() => window.__cards)); await app.close(); };
    const now = () => app.eval(() => window.__cards.at(-1));
    const comesUp = (kind, ms = 15_000) => app.waitFor(k => window.__cards.at(-1).join() === k, kind, ms);
    /** Nothing comes up for a good while longer than the question takes. */
    const quiet = async () => { await sleep(2500); return (await now()).length === 0; };
    const picture = name => app.page.screenshot({ path: path.join(out, `update-question-${name}.png`) }).catch(() => {});
    const openIt = async () => { const r = await app.openBackup(b.dir); await app.homeTiles(); return r.opened; };
    const save = async () => {
      await app.open('Address book', /\d+ cards/);
      const r = await app.exportTo(path.join(scratch, `save-${++saves}`), 'Save contacts', 'vcf');
      return r.notice?.kind === 'status' && r.files.length === 1;
    };
    const question = () => app.api('updates.getState').then(({ value: v }) => ({ autoCheck: v.autoCheck, askLater: v.askLater }));

    try {
      // ── The first start: someone new ──
      await start();
      if (!(await app.api('updates.getState')).value?.supported) {
        // A package that can't update itself, such as one unpacked on Linux: Settings says how to get new versions
        check('this build can\'t update itself, so it never asks', target.kind === 'packaged');
        return;
      }
      check('nothing in the way on the first screen', await quiet(), await now());
      await picture('1-first-screen');
      check('a backup opens', await openIt());
      check('nor while looking around in a backup', await quiet(), await now());

      check('a first save works', await save());
      check('the save\'s own card comes first', await comesUp('check'), await now());
      await picture('2-after-the-save');
      // On the way to its buttons by keyboard
      await sleep(1200);
      for (let i = 0; i < 3; i++) await app.page.keyboard.press('Tab');
      check('Tab leaves it there', (await now()).join() === 'check', await now());
      // "Check automatically" comes up where "Something's wrong" was: a second click there mustn't say yes
      const under = await app.eval(async () => {
        const wrong = [...document.querySelectorAll('.notice-stack button')].find(x => x.textContent.trim() === "Something's wrong").getBoundingClientRect();
        document.querySelector('.notice-stack button[aria-label=Dismiss]').click();
        await new Promise(r => setTimeout(r, 300));
        return document.elementFromPoint(wrong.x + wrong.width / 2, wrong.y + wrong.height / 2)?.closest('button')?.textContent ?? null;
      });
      check('the question isn\'t there at once to be clicked by accident', under !== 'Check automatically' && (await now()).length === 0, { under, now: await now() });
      check('closing that card brings the question', await comesUp('updates'), await now());
      await picture('3-the-question');
      const card = await app.eval(() => { const c = document.querySelector('.update-question'); return { text: c.innerText, buttons: [...c.querySelectorAll('button')].map(x => x.textContent.trim()) }; });
      check('with its two answers', card.buttons.join() === 'Not now,Check automatically' && /Your backups and data are never sent\. You can change this in Settings\./.test(card.text), card);
      check('nothing was answered for them', (await question()).autoCheck === null, await question());

      // While it's up it makes way for a window
      await app.click('Settings');
      await app.waitFor(() => document.querySelector('[role=dialog][aria-label=Settings]'));
      check('it isn\'t behind Settings', await comesUp(''), await now());
      await app.click('Close', { within: '[role=dialog]' });
      check('and is back afterwards', await comesUp('updates'), await now());

      // The next save has the share card to show, and that's the one thing it asks
      check('a second save works', await save());
      check('the second save brings the share card', await comesUp('share'), await now());
      await app.click('Dismiss', { within: '.notice-stack' });
      check('and not the question after it', await quiet(), await now());
      // The third has nothing else: its notice, then the question
      check('a third save works', await save());
      check('the third save says it\'s saved', await comesUp('saved'), await now());
      await app.click('Dismiss', { within: '.save-notices' });
      check('then the question', await comesUp('updates'), await now());
      // Left unanswered, it goes with the backup, and it's in nobody's way until another save
      await app.closeBackup();
      check('not on the list of backups', await quiet(), await now());
      await openIt();
      check('nor in a backup opened after that', await quiet(), await now());
      await stop();

      // ── The next start: still not answered ──
      await start();
      check('the next start: not on the first screen', await quiet(), await now());
      await openIt();
      check('the next start: nor as a backup opens', await quiet(), await now());
      // Its card goes as soon as they do something else, here the next save, and takes the question's turn along
      check('the next start: a save works', await save());
      await comesUp('check');
      await sleep(1200);
      await app.click('Save contacts');
      check('the card makes way for the next Save window', await comesUp(''), await now());
      await picture('4-the-next-save-window');
      await app.click('Cancel', { within: '[role=dialog]' });
      check('for good, and no question comes up in its place', await quiet(), await now());
      check('the next start: another save works', await save());
      await comesUp('saved');
      await app.click('Dismiss', { within: '.save-notices' });
      check('the next start: after that save', await comesUp('updates'), await now());
      await app.click('Not now');
      check('"Not now" closes it', await comesUp(''), await now());
      check('"Not now" isn\'t a no', JSON.stringify(await question()) === '{"autoCheck":null,"askLater":true}', await question());
      check('a save that week works', await save());
      await comesUp('saved');
      await app.click('Dismiss', { within: '.save-notices' });
      check('a save that week doesn\'t ask', await quiet(), await now());
      await stop();

      // ── A week later ──
      await start({ updatesAskAfter: Date.now() - 1000 });
      await openIt();
      check('a week later: not before a save', await quiet(), await now());
      check('a save a week later works', await save());
      await comesUp('check');
      check('"Looks right", with nothing else to ask', await app.click('Looks right'));
      check('a week later: after the save', await comesUp('updates'), await now());
      // Answered in Settings, the question goes too
      await app.click('Settings');
      await app.waitFor(() => document.querySelector('[role=dialog][aria-label=Settings] input[type=checkbox]'));
      // As unticking it does. Ticking it would have an installed build go and check
      await app.eval(() => window.openextract.updates.setAutoCheck(false));
      await app.click('Close', { within: '[role=dialog]' });
      check('answered in Settings, it\'s gone', await quiet(), await now());
      await stop();

      // ── Someone who has answered ──
      await start();
      await openIt();
      check('a save after answering works', await save());
      await comesUp('check');
      await app.click('Dismiss', { within: '.notice-stack' });
      check('someone who has answered isn\'t asked', await quiet(), await now());
      check('no renderer errors', app.seriousErrors().length === 0, app.seriousErrors().slice(0, 5));
      await stop();
      check('never two cards at once, in any of it', seen.length > 10 && seen.every(at => at.length <= 1), seen);
    } finally {
      await app?.close();
    }
  },
};
