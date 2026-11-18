import { readFile, writeFile, realpath } from 'node:fs/promises';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import assert from 'node:assert/strict';
if (!process.argv.includes('--run')) throw Error('Only --run on the disposable live-fork fixture');
const state = JSON.parse(await readFile('/tmp/pigeon-live-fork-state.json', 'utf8'));
assert.ok(state.cwd.includes('pigeon-live-fork-'));
const rpc = new CodexRpc();
await rpc.connect();
const { thread } = await rpc.call('thread/read', { threadId: state.main, includeTurns: false });
assert.equal(await realpath(thread.cwd), await realpath(state.cwd));
const completed = new Set<string>();
rpc.on('notification', (m) => {
  if (m.params?.threadId === state.main && m.method === 'turn/completed')
    completed.add(m.params.turn.id);
});
async function wait(id: string) {
  for (let n = 0; n < 120 && !completed.has(id); n++) await new Promise((r) => setTimeout(r, 500));
  assert.ok(completed.has(id));
}
await rpc.call('thread/resume', { threadId: state.main, excludeTurns: true });
if (thread.status.type === 'active') {
  const id = state.events.filter((e: any) => e.method === 'turn/started').at(-1).turn;
  await rpc.call('turn/interrupt', { threadId: state.main, turnId: id });
  await wait(id);
}
const seed = await rpc.call('turn/start', {
  threadId: state.main,
  input: [
    {
      type: 'text',
      text: 'For the next disposable test, remember marker PIGEON-LIVE-6814. We are comparing Playwright and direct CDP under equivalent conditions. Confirm without tools.',
      text_elements: [],
    },
  ],
});
await wait(seed.turn.id);
const active = await rpc.call('turn/start', {
  threadId: state.main,
  input: [
    {
      type: 'text',
      text: 'Run sleep 240 through the command tool and keep waiting for it. Do not modify files. You may receive explicit steering or interruption while it runs. Remember PIGEON-LIVE-6814.',
      text_elements: [],
    },
  ],
});
await writeFile(
  '/tmp/pigeon-live-fork-reset.json',
  JSON.stringify(
    {
      main: state.main,
      root: state.root,
      cwd: state.cwd,
      seedTurn: seed.turn.id,
      activeTurn: active.turn.id,
      baselineEvents: state.events.length,
    },
    null,
    2,
  ),
);
await rpc.close();
