// Tests for who answers Ask, as the panel shows it (src/components/ask/AskPanel.tsx): the name, the notice
// that comes before anything is sent to a company it hasn't been read for, the choice of models, and the line
// while the backup is read for searching by meaning. The app's side is in ask.test.mjs, openextract.app's in
// ask-relay.test.mjs. Then the relay inside OpenExtract Ask Preview (scripts/ask-preview/, electron/askPreview.ts,
// scripts/package-ask-preview.mjs), and that no other build has or loads it. No network.
// Run with: node --test scripts/ask-who.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { root } from './test-helpers/load-ts.mjs';
import { find, textOf } from './test-helpers/hooks-runtime.mjs';
import { freshDir, loadElectronModule } from './test-helpers/electron-env.mjs';
import { openPanel, standingOf } from './test-helpers/ask-panel.mjs';
import { RELAY_FILES, builderConfig, writeRelay } from './package-ask-preview.mjs';

const require = createRequire(import.meta.url);
const preview = require('./ask-preview/relay.js');
const keyVector = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/ai-key-vector.json'), 'utf8'));

const open = (id, label, maker, runs_on) => ({ id, label, maker, runs_on, through: 'Vercel', no_keeping: true, no_training: true, to: `${runs_on} through Vercel` });
const DEEPSEEK = open('deepseek', 'DeepSeek V4.1 Flash', 'DeepSeek', 'Baseten');
const MISTRAL = open('mistral', 'Mistral 5 Flash', 'Mistral', 'Mistral');
const CHOICE = { who: DEEPSEEK, choices: [DEEPSEEK, MISTRAL], direct: true };
const DONE = { type: 'done', seconds: 2, tools: 1, isError: false, model: 'deepseek/deepseek-v4.1-flash-1214' };

const notice = p => find(p.out, el => el.props?.onRead && el.props.question);
const picker = p => find(p.out, el => el.type === 'select');
const box = p => find(p.out, el => el.type === 'textarea').props.value;

describe('who the panel says answers', () => {
  test('Claude Opus 5.5 and Anthropic, as before, when the app says nothing else', async t => {
    const p = await openPanel(t);
    assert.match(p.html, /data-ask-left="true">Claude Opus 5\.5/);
    assert.match(p.html, /Claude looks through the messages/);
    assert.match(p.html, /Claude reads to answer it go to Anthropic through openextract\.app, which keeps none of it\./);
    assert.equal(picker(p), undefined);
  });

  test('another model is named everywhere, and Claude nowhere', async t => {
    const p = await openPanel(t, { intro: { who: DEEPSEEK, choices: [] }, start: { who: DEEPSEEK } });
    assert.match(p.html, /data-ask-left="true">DeepSeek V4\.1 Flash/);
    assert.match(p.html, /DeepSeek V4\.1 Flash looks through the messages/);
    assert.match(p.html, /go to Baseten through Vercel and openextract\.app, which keeps none of it\./);
    await p.ask('Who came?');
    await p.event({ ...DONE, isError: true });
    assert.match(p.html, /DeepSeek V4\.1 Flash couldn't answer that\./);
    assert.match(p.html, /data-ask-left="true">DeepSeek V4\.1 Flash/, 'not the gateway’s name for it');
    assert.doesNotMatch(p.html, /Claude|Anthropic/);
  });
});

describe('the notice', () => {
  test('is read for the company it names', async t => {
    const read = [];
    const p = await openPanel(t, { intro: { who: DEEPSEEK, noticeRead: false }, start: { who: DEEPSEEK, noticeRead: false }, api: { readNotice: async to => { read.push(to); } } });
    await p.ask('Who came?');
    assert.deepEqual(p.calls, [], 'nothing sent yet');
    assert.match(p.html, /goes to Baseten, the company whose computers run it, through openextract\.app and Vercel\./);
    notice(p).props.onRead();
    await p.draw();
    assert.deepEqual(read, ['Baseten through Vercel']);
    assert.deepEqual(p.calls, [['send', 'Who came?']]);
    assert.equal(notice(p), undefined);
  });

  test('comes back when someone else turns out to answer: the question waits, unsent, and "Not now" keeps it in the box', async t => {
    const p = await openPanel(t);
    await p.ask('Who came?');
    await p.event({ type: 'notice', who: DEEPSEEK });
    assert.equal(notice(p).props.question, 'Who came?');
    assert.match(p.html, /DeepSeek gets none of it/);
    assert.doesNotMatch(p.html, /Thinking/, 'no answer is being waited for');
    notice(p).props.onCancel();
    await p.draw();
    assert.equal(box(p), 'Who came?');
    await p.ask('Who came?');
    notice(p).props.onRead();
    await p.draw();
    assert.deepEqual(p.calls, [['send', 'Who came?'], ['send', 'Who came?']]);
  });
});

describe('the choice of models', () => {
  test('shows only when there is one; another starts the conversation over, with its own notice', async t => {
    const picked = [];
    const p = await openPanel(t, { intro: CHOICE, start: CHOICE,
      api: { setModel: async (id, model) => { picked.push([id, model]); return { who: MISTRAL, noticeRead: false }; } } });
    assert.deepEqual(picker(p).props.children.map(textOf), ['DeepSeek V4.1 Flash', 'Mistral 5 Flash']);
    await p.ask('Who came?');
    await p.event({ type: 'text', text: 'Theo came.' });
    await p.event(DONE);
    assert.match(p.html, /Theo came\./);
    picker(p).props.onChange({ target: { value: 'mistral' } });
    await p.draw();
    assert.deepEqual(picked, [['c1', 'mistral']]);
    assert.equal(picker(p).props.value, 'mistral');
    assert.doesNotMatch(p.html, /Theo came\./);
    assert.match(p.html, /go to Mistral through Vercel\./);
    await p.ask('And who left?');
    assert.ok(notice(p), 'Mistral gets it now, not Baseten');
    assert.deepEqual(p.calls, [['send', 'Who came?']]);
  });

  test('before Ask is used, a choice is for the first conversation', async t => {
    const picked = [];
    const p = await openPanel(t, { intro: CHOICE, api: { setModel: async (id, model) => { picked.push([id, model]); return { who: MISTRAL, noticeRead: true }; } } });
    picker(p).props.onChange({ target: { value: 'mistral' } });
    await p.draw();
    assert.deepEqual(picked, [[null, 'mistral']]);
  });
});

describe('while the backup is read for searching by meaning', () => {
  test('one quiet line, gone when it is done', async t => {
    const p = await openPanel(t, { start: { meaning: { state: 'reading', done: 10, total: 100 } } });
    assert.doesNotMatch(p.html, /data-ask-meaning/);
    await p.ask('Who came?');
    assert.match(p.html, /data-ask-meaning="true">Learning what this backup's messages mean: 10%\. Ask works meanwhile\./);
    await p.event({ type: 'meaning', state: 'reading', done: 43, total: 100 });
    assert.match(p.html, /: 43%/);
    await p.event({ type: 'meaning', state: 'ready', done: 100, total: 100 });
    assert.doesNotMatch(p.html, /data-ask-meaning/);
  });

  test("something to put right first, such as the test build's missing key, shows as soon as Ask opens", async t => {
    const p = await openPanel(t, { quiet: false, start: { ...CHOICE, problem: preview.NO_KEY } });
    assert.match(p.html, /security add-generic-password -U -a ask-models -s "OpenExtract ask-models AI Gateway" -w/);
  });
});

// ── The relay inside OpenExtract Ask Preview ──────────────────────────────

const post = async (url, body) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const ASKER = { install: 'ab'.repeat(16), phone: 'JN35Q4HN', keys: [], names_model: true };

describe("the test build's own relay", () => {
  test('answers as openextract.app does, with a choice of two and no real limit, only on this computer and only under its secret', async t => {
    const relay = preview.createRelay({ seed: keyVector.seed, findKey: () => 'vck-test' });
    t.after(relay.stop);
    assert.deepEqual([relay.who.model.id, relay.who.models.map(m => m.id)], ['deepseek', ['deepseek', 'mistral']]);
    const url = await relay.start();
    assert.equal(await relay.start(), url, 'started once');
    const { protocol, hostname, pathname, origin } = new URL(url);
    assert.deepEqual([protocol, hostname], ['http:', '127.0.0.1']);
    assert.match(pathname, /^\/[\w-]{32}\/api\/ask$/);
    const st = await post(`${url}/status`, ASKER);
    assert.deepEqual([st.status, st.body.free.of, st.body.model.id, st.body.models.length], [200, 1000, 'deepseek', 2]);
    for (let i = 0; i < 12; i++) assert.equal((await post(`${url}/question`, { ...ASKER, model: 'mistral' })).status, 200, `question ${i + 1}`);
    for (const wrong of [`${origin}/api/ask/status`, `${origin}/${'x'.repeat(32)}/api/ask/status`, `${url}/nothing`]) {
      assert.equal((await post(wrong, ASKER)).status, 404);
    }
  });

  test('without a key it says how to add one, and finds it once it is there', async t => {
    let key = null;
    const relay = preview.createRelay({ seed: keyVector.seed, findKey: () => key });
    t.after(relay.stop);
    const url = await relay.start();
    const none = await post(`${url}/status`, ASKER);
    assert.deepEqual([none.status, none.body.error.type], [503, 'no_gateway_key']);
    assert.ok(none.body.error.message.endsWith('security add-generic-password -U -a ask-models -s "OpenExtract ask-models AI Gateway" -w'));
    key = 'vck-test';
    assert.equal((await post(`${url}/status`, ASKER)).status, 200);
  });

  test('the key comes from the Keychain by name, or the environment, and never into an error', () => {
    const calls = [];
    const run = (command, args) => { calls.push([command, ...args]); return 'vck-from-keychain\n'; };
    assert.equal(preview.gatewayKey({}, run), 'vck-from-keychain');
    assert.deepEqual(calls, [['/usr/bin/security', 'find-generic-password', '-s', 'OpenExtract ask-models AI Gateway', '-w']]);
    assert.equal(preview.gatewayKey({ AI_GATEWAY_API_KEY: 'vck-env' }, run), 'vck-env');
    assert.equal(preview.gatewayKey({}, () => { throw new Error('not found'); }), null);
  });

  test('packaged, it runs from its own folder alone', async t => {
    const folder = path.join(freshDir('resources'), 'ask-relay');
    writeRelay(folder, { seed: keyVector.seed });
    fs.writeFileSync(path.join(folder, 'api', 'ask-allowed.json'), '{"instructions":[],"prompts":[],"tools":[]}');
    const relay = createRequire(path.join(folder, 'x.js'))('./relay.js').createRelay({ findKey: () => 'vck-test' });
    t.after(relay.stop);
    const q = await post(`${await relay.start()}/question`, ASKER);
    assert.equal(q.status, 200);
    assert.ok(q.body.token.startsWith('OEAT1-'));
  });
});

describe('only OpenExtract Ask Preview has it', () => {
  const { testRelayFile, loadTestRelay } = loadElectronModule('askPreview').module;
  const resources = () => {
    const dir = freshDir('resources');
    writeRelay(path.join(dir, 'ask-relay'), { seed: keyVector.seed });
    return dir;
  };

  test("a regular release or the Ask edition ignores the folder, even when it's there and whatever the environment says", () => {
    const resourcesPath = resources();
    const env = { OPENEXTRACT_ASK_PREVIEW: '1', OPENEXTRACT_ASK_RELAY_FOLDER: path.join(resourcesPath, 'ask-relay') };
    for (const flavor of [undefined, null, '', 'ask', true]) {
      assert.equal(testRelayFile({ flavor, isDev: false, resourcesPath, env }), null);
      assert.equal(loadTestRelay({ flavor, isDev: false, resourcesPath, env }, () => {}), null);
    }
    assert.equal(testRelayFile({ flavor: undefined, isDev: true, resourcesPath, env: {} }), null, 'nor development, unless asked');
  });

  test('the preview loads it, and a preview without it answers through openextract.app', () => {
    const resourcesPath = resources();
    assert.equal(testRelayFile({ flavor: 'ask-preview', isDev: false, resourcesPath, env: {} }), path.join(resourcesPath, 'ask-relay', 'relay.js'));
    assert.equal(loadTestRelay({ flavor: 'ask-preview', isDev: false, resourcesPath }, () => {}).who.model.id, 'deepseek');
    assert.equal(loadTestRelay({ flavor: 'ask-preview', isDev: false, resourcesPath: freshDir('resources') }, () => {}), null);
  });

  test('nothing that builds a release carries it or its flavour', () => {
    const builds = ['package.json', ...fs.readdirSync(path.join(root, '.github/workflows')).map(f => `.github/workflows/${f}`)];
    assert.ok(builds.some(f => f.endsWith('ask-edition.yml')) && builds.some(f => f.endsWith('release.yml')));
    for (const file of builds) {
      assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /ask-relay|ask-preview|openextractFlavor/, file);
    }
  });

  test('its package: its own name and id, never published or updated, signed as the regular app is', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const config = builderConfig({ version: '0.28.0-ask.2', out: '/out', askServer: '/ask-server', relay: '/ask-relay' });
    assert.deepEqual([config.appId, config.productName, config.publish], ['com.openextract.askpreview', 'OpenExtract Ask Preview', null]);
    assert.deepEqual(config.extraMetadata, { openextractFlavor: 'ask-preview', version: '0.28.0-ask.2' });
    assert.deepEqual(config.extraResources.map(r => r.to).sort(), ['ask-relay', 'ask-server', 'python']);
    assert.notEqual(config.appId, pkg.build.appId);
    for (const k of ['hardenedRuntime', 'entitlements', 'entitlementsInherit']) assert.equal(config.mac[k], pkg.build.mac[k]);
    assert.deepEqual(RELAY_FILES.map(f => f.to).sort(), ['api/ai-key.js', 'api/ask-allowed.json', 'api/ask.js', 'memory-store.js', 'relay.js']);
  });
});
