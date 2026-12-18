import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { discussionVerified } from '../src/core/compatibility.js';
import { CompatibilityNotices } from '../src/transports/slack/compatibility.js';
import { Voice } from '../src/conversation/voice.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const config = { teamId: 'T', userId: 'U', dmChannel: 'D1', codexBin: 'codex' };
const voice = new Voice({ proactiveness: 'quiet' });
test('discussion is enabled only for exact verified daemon versions', () => {
  for (const version of ['0.170.0', '0.178.0', '0.179.0'])
    assert.equal(discussionVerified(version), true);
  for (const version of ['0.179.0-beta.1', '0.179.1', '0.180.0', undefined])
    assert.equal(discussionVerified(version), false);
});

test('compatibility warning survives restart and follows version changes without reconnect spam', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pigeon-compat-'));
  const path = join(dir, 'db');
  let store = new Store(path);
  try {
    let notices = new CompatibilityNotices(store);
    notices.observe(config, '0.170.0', voice);
    assert.equal(store.outgoing().length, 0);
    const id = notices.observe(config, '0.999.0', voice)!;
    notices.observe(config, '0.999.0', voice);
    assert.equal(store.outgoing().length, 1);
    const row = store.outgoing()[0];
    assert.equal(row.channel, 'D1');
    assert.equal(row.root, '');
    assert.match(row.text, /disabled.*discussion.*0\.999\.0.*status.*sessions/);
    store.close();
    store = new Store(path);
    notices = new CompatibilityNotices(store);
    assert.equal(notices.observe(config, '0.999.0', voice), id);
    store.sent(id);
    new CompatibilityNotices(store).observe(config, '0.999.0', voice);
    assert.equal(store.outgoing().length, 0);
    notices.observe(config, '0.170.0', voice);
    assert.match(store.outgoing()[0].text, /available again/);
    store.sent(store.outgoing()[0].id);
    assert.notEqual(notices.observe(config, '0.999.0', voice), id);
    assert.equal(store.outgoing().length, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test('unpaired channels stay silent and obsolete unsent warnings are retired', () => {
  const store = new Store(':memory:');
  const notices = new CompatibilityNotices(store);
  notices.observe({ ...config, userId: undefined }, undefined, voice);
  notices.observe({ ...config, dmChannel: 'C1' }, undefined, voice);
  assert.equal(store.outgoing().length, 0);
  notices.observe(config, undefined, voice);
  assert.doesNotMatch(store.outgoing()[0].text, /undefined/);
  notices.observe(config, '0.179.1', new Voice({ language: 'es' }));
  assert.equal(store.outgoing().length, 1);
  assert.match(store.outgoing()[0].text, /desactivado.*0\.179\.1/);
  notices.observe(config, '0.170.0', voice);
  assert.equal(store.outgoing().length, 0);
  store.close();
});

test('an upgrade of Pigeon alone restores discussion on 0.178.0 and announces it once', () => {
  const store = new Store(':memory:');
  store.db.exec(
    'CREATE TABLE compatibility_notices(recipient TEXT PRIMARY KEY, version TEXT, notice TEXT)',
  );
  store.db
    .prepare('INSERT INTO compatibility_notices VALUES(?,?,?)')
    .run(JSON.stringify(['T', 'U', 'D1']), '0.178.0', 'old-warning');
  for (let n = 0; n < 2; n++) new CompatibilityNotices(store).observe(config, '0.178.0', voice);
  assert.equal(store.outgoing().length, 1);
  assert.match(store.outgoing()[0].text, /available again.*0\.178\.0/);
  store.close();
});

test('an upgrade restores discussion on the same 0.179.0 daemon', () => {
  const store = new Store(':memory:');
  new CompatibilityNotices(store);
  store.db
    .prepare('INSERT INTO compatibility_notices VALUES(?,?,?,?)')
    .run(JSON.stringify(['T', 'U', 'D1']), '0.179.0', 'old-warning', 0);
  for (let n = 0; n < 2; n++) new CompatibilityNotices(store).observe(config, '0.179.0', voice);
  assert.equal(store.outgoing().length, 1);
  assert.match(store.outgoing()[0].text, /available again.*0\.179\.0/);
  store.close();
});
