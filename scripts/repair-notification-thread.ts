import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { home, readConfig } from '../src/config.js';
import { readSecret } from '../src/security/keychain.js';
import { slackLogger } from '../src/log.js';
import { WebClient } from '@slack/web-api';
import { Conversations } from '../src/core/conversations.js';
import { Selectors } from '../src/transports/slack/selectors.js';
import type { Store } from '../src/store.js';
if (!process.argv.includes('--run'))
  throw Error(
    'Pass --run to repair only the exact Pigeon notification thread reported by the paired user.',
  );
const root = process.argv[process.argv.indexOf('--run') + 1],
  config = readConfig(),
  channel = config.dmChannel!;
if (!root || !/^\d+\.\d+$/.test(root))
  throw Error('Supply the exact Pigeon notification timestamp after --run');
const db = new DatabaseSync(join(home, 'pigeon.sqlite'));
db.exec('PRAGMA busy_timeout=3000');
try {
  const origin = db
    .prepare('SELECT DISTINCT session FROM human_requests WHERE channel=? AND root=?')
    .all(channel, root) as any[];
  if (origin.length !== 1) throw Error('Origin is ambiguous; no repair');
  const binding = db
    .prepare('SELECT session FROM bindings WHERE channel=? AND root=?')
    .get(channel, root) as any;
  if (binding?.session !== origin[0].session) throw Error('Existing selection differs; preserved');
  const journal = new Conversations(db),
    selectors = new Selectors({ db } as Store);
  const slack = new WebClient(await readSecret('bot'), {
    logger: slackLogger,
    timeout: 10000,
    retryConfig: { retries: 0 },
  });
  const bot = (await slack.auth.test()).user_id;
  const page = await slack.conversations.replies({ channel, ts: root, limit: 15 });
  let retired = 0,
    indexed = 0;
  for (const m of page.messages || []) {
    if (!m.ts || !m.text || ![bot, config.userId].includes(m.user)) continue;
    const picker =
      m.user === bot &&
      (m.blocks || []).some((b: any) => b.accessory?.action_id?.startsWith('session_'));
    if (picker) {
      selectors.edit(
        `legacy:${m.ts}`,
        channel,
        m.ts,
        'Connected to this session. This thread keeps its session; send “sessions” only if you want to switch.',
      );
      retired++;
      continue;
    }
    journal.record({
      id: `slack:${channel}:${m.ts}`,
      channel,
      root,
      session: origin[0].session,
      source: m.ts === root ? 'main' : m.user === bot ? 'pigeon_history' : 'human',
      text: m.text,
      ts: m.ts,
      state: m.user === bot ? 'delivered' : 'received',
      created: Math.round(Number(m.ts) * 1000),
    });
    indexed++;
  }
  db.prepare(
    'INSERT OR REPLACE INTO conversation_sync(channel,root,session,updated,cursor) VALUES(?,?,?,?,?)',
  ).run(channel, root, origin[0].session, Date.now(), page.response_metadata?.next_cursor || null);
  console.log(
    JSON.stringify({
      exactNotificationProvenanceVerified: true,
      existingBindingPreserved: true,
      threadMessagesIndexed: indexed,
      legacyPickersQueuedForReplacement: retired,
      privateContentsPrinted: false,
    }),
  );
} finally {
  db.close();
}
