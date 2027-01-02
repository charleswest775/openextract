// The line of facts beside the title of Backup details (src/components/explore/BackupDashboard.tsx): the serial
// number, which the police or an insurer ask for, in the iOS version's place, right after the iPhone's name.
// Run with: node --test scripts/backup-details.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

test('Backup details says the serial number after the name; without one, the iOS version', t => {
  const bridge = fakeBridge({});
  t.after(bridge.restore);
  const BackupDashboard = loadTs('src/components/explore/BackupDashboard.tsx').default;
  const line = overview => {
    const stats = {
      overview: {
        device_name: 'Test iPhone', product_type: 'iPhone17,1', ios_version: '26.5', last_backup: '2026-11-20T18:00:00+00:00', encrypted: false, size_gb: 1.24,
        total_messages: 0, total_photos: 0, total_videos: 0, photos_in_backup: 0, total_contacts: 0, total_calls: 0, total_voicemails: 0, total_notes: 0, ...overview,
      },
      messages: { top_conversations: [] }, photos: { by_kind: {} }, calls: { top_contacts: [] }, notes: {}, voicemails: {}, errors: [],
    };
    return renderToStaticMarkup(createElement(BackupDashboard, { udid: 'u1', stats, loading: false, error: null, onNavigate() {} }))
      .match(/<header[\s\S]*?<\/header>/)[0].replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  };
  assert.match(line({ serial_number: 'SYNELHXLSTVG' }), /\|Backup details\|Test iPhone · Serial number SYNELHXLSTVG · Backed up November 2\d, 2026 · 1\.2 GB\|/);
  for (const serial_number of ['', undefined]) {
    assert.match(line({ serial_number }), /\|Backup details\|Test iPhone · iOS 26\.5 · Backed up/);
  }
});
