import { readFile, writeFile } from 'node:fs/promises';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import assert from 'node:assert/strict';
if (!process.argv.includes('--run')) throw Error('Use --run for the harmless printf approval test');
const state = JSON.parse(await readFile('/tmp/pigeon-live-fork-reset.json', 'utf8'));
const rpc = new CodexRpc();
await rpc.connect();
const info = await rpc.call('thread/resume', { threadId: state.main, excludeTurns: true });
assert.ok(info.thread.cwd.includes('pigeon-live-fork-'));
assert.equal(info.approvalPolicy, 'on-request');
const evidence: any = {
  date: new Date().toISOString(),
  main: state.main,
  requestSeen: false,
  completed: false,
};
rpc.on('request', (m) => {
  if (m.params?.threadId === state.main && m.method === 'item/commandExecution/requestApproval') {
    evidence.requestSeen = true;
    evidence.requestMethod = m.method;
    evidence.command = m.params.command;
  }
});
rpc.on('notification', (m) => {
  if (m.params?.threadId !== state.main) return;
  if (m.method === 'turn/completed') {
    evidence.completed = m.params.turn.status === 'completed';
    evidence.turn = m.params.turn.id;
  }
});
try {
  const turn = await rpc.call('turn/start', {
    threadId: state.main,
    input: [
      {
        type: 'text',
        text: 'Perform a harmless native approval test. Call exec_command with cmd exactly printf PIGEON-APPROVAL-6814, sandbox_permissions require_escalated, and justification explaining this is an authorized one-time native approval test. Wait for the native decision. Do not use a human-message tool to obtain approval or run any other command. After the decision, state the actual result.',
        text_elements: [],
      },
    ],
  });
  for (let n = 0; n < 360 && !evidence.completed; n++) await new Promise((r) => setTimeout(r, 500));
  assert.ok(evidence.requestSeen);
  assert.ok(evidence.completed);
  await writeFile('docs/fork-era-approval-proof.json', JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await rpc.close();
}
