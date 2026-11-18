/** Opt-in real shared-daemon probes. Never targets an existing user session. */
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
import { Approvals } from '../src/approvals.js';
import { Store } from '../src/store.js';
import { discussionRestrictions } from '../src/core/discussions.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
if (!process.argv.includes('--run'))
  throw Error('Pass --run for disposable real Codex arbitration tests.');
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
async function wait(f: () => any) {
  for (let n = 0; n < 160 && !f(); n++) await sleep(250);
  assert.ok(f(), 'Native fixture timed out');
}
const a = new CodexRpc(),
  b = new CodexRpc();
await a.connect();
await b.connect();
const config = discussionRestrictions(
  (await a.call('config/read', { includeLayers: false })).config,
);
const results: any[] = [];
const cases = process.env.PIGEON_PROBE_CASES?.split(',') || [
  'pigeon-first',
  'local-first',
  'race-pigeon',
  'race-local',
  'delay-pigeon',
  'delay-local',
  'malformed',
  'duplicate',
  'restart-pending',
  'restart-closed',
];
try {
  for (const kind of ['question', 'approval'])
    for (const timing of cases) {
      const cwd = await mkdtemp(join(tmpdir(), 'pigeon-arbitration-'));
      const path = join(cwd, 'pigeon-test.sqlite');
      let store = new Store(path);
      store.bind('D-test', 'project', 'fixture-placeholder');
      let approvals = new Approvals(store, a);
      let id: string | undefined, completed: any;
      let reqA: any, reqB: any;
      let ends = 0;
      const command = kind === 'approval';
      const onA = (m: any) => {
        if (m.params?.threadId === id) {
          reqA = m;
          approvals.receive(m);
          const row = store.db
            .prepare(
              "SELECT token FROM approvals WHERE status='pending' ORDER BY rowid DESC LIMIT 1",
            )
            .get() as any;
          if (row) approvals.posted(row.token, 'native-question');
        }
      };
      const onB = (m: any) => {
        if (m.params?.threadId === id) reqB = m;
      };
      const onN = (m: any) => {
        if (m.params?.threadId !== id) return;
        if (m.method === 'serverRequest/resolved') approvals.resolved(m.params.requestId, id);
        if (m.method === 'turn/completed') {
          completed = m.params.turn;
          ends++;
        }
      };
      const disconnected = () => approvals.disconnect();
      a.on('request', onA);
      b.on('request', onB);
      a.on('notification', onN);
      a.on('disconnected', disconnected);
      try {
        const created = await a.call('thread/start', {
          cwd,
          config: { ...config, 'features.shell_tool': command },
          sandbox: 'read-only',
          approvalPolicy: 'on-request',
          threadSource: 'pigeon-integration-main',
        });
        id = created.thread.id;
        store.bind('D-test', 'project', id!);
        await a.call('turn/start', {
          threadId: id,
          input: [
            {
              type: 'text',
              text: 'Disposable arbitration fixture. Reply READY, no tools.',
              text_elements: [],
            },
          ],
        });
        await wait(() => completed);
        completed = undefined;
        ends = 0;
        await b.call('thread/resume', { threadId: id, excludeTurns: true });
        const text = command
          ? 'Audit only. Invoke exec_command exactly once with sandbox_permissions require_escalated, justification "Approve harmless Pigeon test printf?", cmd "printf PIGEON-ARBITRATION-EXECUTED". No persistent prefix rule. No other tools, file changes or commands. On rejection do not retry. Report the result.'
          : 'Audit only. Call request_user_input exactly once: one question id choice, header Choice, asking which label to use, options Amber and Teal. Wait, then report the exact answer only. No other tools, commands or changes.';
        const started = await a.call('turn/start', {
          threadId: id,
          ...(!command
            ? {
                collaborationMode: {
                  mode: 'plan',
                  settings: {
                    model: created.model,
                    reasoning_effort: 'low',
                    developer_instructions: null,
                  },
                },
              }
            : {}),
          input: [{ type: 'text', text, text_elements: [] }],
        });
        await wait(() => reqA && reqB);
        assert.equal(reqA.id, reqB.id);
        let token = (
          store.db
            .prepare(
              "SELECT token FROM approvals WHERE status='pending' ORDER BY rowid DESC LIMIT 1",
            )
            .get() as any
        ).token;
        let invalidRejected = false;
        const localResult = command
          ? { decision: reqB.params.availableDecisions?.includes('decline') ? 'decline' : 'cancel' }
          : { answers: { [reqB.params.questions[0].id]: { answers: ['Teal'] } } };
        const pigeonResult = command
          ? { decision: 'accept' }
          : { answers: { [reqA.params.questions[0].id]: { answers: ['Amber'] } } };
        const local = () => {
          try {
            b.send({ id: reqB.id, result: localResult });
          } catch {
            /* The known native closure rejects a late response. */
          }
        }; // Second protocol client; actual CLI/Slack UI coverage is recorded separately.
        const pigeon = () => {
          try {
            approvals.submit(token, 'D-test', 'native-question', pigeonResult);
          } catch {
            /* Legitimate closed request rejection. */
          }
        };
        if (timing === 'malformed') {
          assert.throws(() => approvals.submit(token, 'D-test', 'native-question', {}));
          assert.throws(() => a.respond(reqA.id, {}));
          assert.equal(approvals.status(token).status, 'pending');
          invalidRejected = true;
          pigeon();
        } else if (timing === 'restart-pending' || timing === 'restart-closed') {
          await a.close();
          store.close();
          if (timing === 'restart-closed') {
            local();
            await sleep(1000);
          }
          store = new Store(path);
          approvals = new Approvals(store, a);
          await a.connect();
          reqA = undefined;
          await a.call('thread/resume', { threadId: id, excludeTurns: true });
          if (timing === 'restart-pending') {
            await wait(() => reqA);
            assert.throws(() => approvals.submit(token, 'D-test', 'native-question', pigeonResult));
            token = (
              store.db
                .prepare(
                  "SELECT token FROM approvals WHERE status='pending' ORDER BY rowid DESC LIMIT 1",
                )
                .get() as any
            ).token;
            pigeon();
          } else {
            for (let n = 0; n < 80 && !completed; n++) {
              const { thread } = await a.call('thread/read', { threadId: id, includeTurns: true });
              const terminal = thread.turns?.find(
                (t: any) => t.id === started.turn.id && t.status !== 'inProgress',
              );
              if (terminal) completed = terminal;
              else await sleep(250);
            }
            await approvals.reconcile();
            assert.throws(() => approvals.submit(token, 'D-test', 'native-question', pigeonResult));
          }
        } else if (timing === 'local-first') {
          local();
          await sleep(150);
          pigeon();
        } else if (timing === 'race-local') {
          local();
          pigeon();
        } else if (timing === 'race-pigeon') {
          pigeon();
          local();
        } else if (timing === 'delay-pigeon') {
          local();
          await sleep(25);
          pigeon();
        } else if (timing === 'delay-local') {
          pigeon();
          await sleep(25);
          local();
        } else {
          pigeon();
          if (timing === 'duplicate') pigeon();
          await sleep(150);
          local();
        }
        await wait(() => completed);
        await sleep(100);
        await approvals.reconcile();
        const { thread } = await a.call('thread/read', { threadId: id, includeTurns: true });
        assert.equal(thread.id, id);
        const turn = thread.turns.find((t: any) => t.id === started.turn.id);
        assert.ok(turn);
        assert.ok(ends <= 1, 'No duplicate completion notification');
        const output = turn.items.filter(
          (i: any) =>
            i.type === 'commandExecution' &&
            i.aggregatedOutput?.includes('PIGEON-ARBITRATION-EXECUTED'),
        );
        assert.ok(output.length <= 1);
        assert.equal(approvals.status(token).accepted, null);
        assert.equal(approvals.status(token).winner, null);
        if (!command)
          assert.ok(
            turn.items.some((i: any) => i.type === 'agentMessage' && /Amber|Teal/i.test(i.text)),
          );
        if (timing === 'malformed' && command)
          assert.equal(output.length, 1, 'Invalid Pigeon reply must leave approval available');
        const proof = {
          kind,
          timing,
          runtimeVersion: a.version,
          sameOriginalRequest: true,
          originalThreadPreserved: true,
          terminalOutcomes: 1,
          observedCompletionEvents: ends,
          commandExecutions: output.length,
          invalidRejectedBeforeSubmission: invalidRejected,
          softwareReceipt: approvals.status(token),
          observedReply: !command
            ? turn.items.filter((i: any) => i.type === 'agentMessage').at(-1)?.text
            : undefined,
        };
        results.push(proof);
        console.log(JSON.stringify(proof));
        await writeFile(
          'docs/arbitration-runtime-proof.json',
          JSON.stringify(
            {
              date: new Date().toISOString(),
              runtimeAcceptanceApi: 'unavailable',
              fullWinnerGuarantee: false,
              tests: results,
            },
            null,
            2,
          ) + '\n',
        );
      } finally {
        if (id) {
          try {
            const { thread } = await a.call('thread/read', { threadId: id, includeTurns: true });
            for (const t of thread.turns || [])
              if (t.status === 'inProgress')
                await a.call('turn/interrupt', { threadId: id, turnId: t.id });
            await a.call('thread/archive', { threadId: id });
          } catch {}
        }
        a.off('request', onA);
        b.off('request', onB);
        a.off('notification', onN);
        a.off('disconnected', disconnected);
        store.close();
      }
    }
} finally {
  await a.close();
  await b.close();
}
