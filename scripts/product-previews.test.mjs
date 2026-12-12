import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../website/static/', import.meta.url));
const read = file => readFileSync(path.join(root, file), 'utf8');
const previews = ['case-studio.html', 'pricing.html', 'features.html', 'memories.html', 'ai/index.html'];

test('product previews do not accept payments or collect backup data', () => {
  for (const file of previews) {
    const html = read(file);
    if (file === 'features.html') {
      assert.match(html, /name="robots" content="index, follow"/);
      assert.ok(read('sitemap.xml').includes('https://www.openextract.app/features</loc>'));
    } else {
      assert.match(html, /name="robots" content="noindex"/, file);
    }
    assert.doesNotMatch(html, /<form|type="file"|\/support\/pay|\/ai\/buy|buy\.stripe/i, file);
    for (const [, script] of html.matchAll(/<script[^>]+src="([^"]+)"/g)) {
      assert.match(script, /^\/js\//);
      assert.doesNotMatch(read(script), /fetch\(|XMLHttpRequest|sendBeacon|localStorage/);
    }
  }
  assert.match(read('ai/index.html'), /provider receives the records/);
  assert.match(read('pricing.html'), /no account, subscription or payment required/i);
});

test('product navigation targets existing files and sections', () => {
  for (const file of previews) {
    for (const [, target] of read(file).matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (target.startsWith('https:')) continue;
      const [route, anchor] = target.split('#');
      const resolved = !route ? file : [route + '.html', route + '/index.html', route]
        .find(candidate => existsSync(path.join(root, candidate)));
      assert.ok(resolved, file + ' → ' + target);
      if (anchor) assert.ok(read(resolved).includes('id="' + anchor + '"'), file + ' → ' + target);
    }
  }
});

test('Ask AI describes public availability and the in-app setup link resolves', () => {
  const bridge = read('../../src/lib/askAi.ts');
  const route = bridge.match(/AI_GUIDE_URL = 'https:\/\/www\.openextract\.app(.*?)'/)[1];
  const guide = read(route + '.html');
  assert.ok(read('ai/index.html').includes('href="' + route + '"'));
  assert.match(read('ai/index.html'), /not in the public download yet/);
  assert.match(read('pricing.html'), /public download does not include Ask AI/);
  for (const phrase of ['Test builds only', 'Claude Desktop', 'ChatGPT', 'Claude Code',
    'Never paste a backup password', 'cannot open encrypted backups', 'cloud AI provider receives']) {
    assert.ok(guide.includes(phrase), phrase);
  }
});
