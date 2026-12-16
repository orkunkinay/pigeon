import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexRpc } from '../src/runtimes/codex/rpc.js';
test('real Unix WebSocket transport correlates interleaved responses and rejects pending work on disconnect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pigeon-rpc-')),
    sock = join(dir, 'c.sock');
  const server = createServer();
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) =>
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.method === 'initialize')
        ws.send(JSON.stringify({ id: m.id, result: { userAgent: 'pigeon/0.177.4' } }));
      if (m.method === 'probe')
        setTimeout(() => ws.send(JSON.stringify({ id: m.id, result: m.params })), m.params.delay);
      if (m.method === 'thread/read' || m.method === 'disconnect') ws.close();
    }),
  );
  await new Promise<void>((r) => server.listen(sock, r));
  const rpc = new CodexRpc();
  try {
    const connecting = rpc.connect(sock);
    assert.equal(rpc.connected, false);
    await connecting;
    assert.equal(rpc.version, '0.177.4');
    await assert.rejects(rpc.history('thread/read', { threadId: 'large' }), /disconnected/);
    assert.equal(rpc.connected, true);
    const [a, b] = await Promise.all([
      rpc.call('probe', { name: 'a', delay: 15 }),
      rpc.call('probe', { name: 'b', delay: 1 }),
    ]);
    assert.equal(a.name, 'a');
    assert.equal(b.name, 'b');
    await assert.rejects(rpc.call('disconnect', {}), /disconnected/);
    assert.equal(rpc.connected, false);
  } finally {
    await rpc.close();
    wss.close();
    await new Promise<void>((r) => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('response boundary refuses malformed frames without consuming a pending request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pigeon-rpc-')),
    sock = join(dir, 'c.sock');
  const server = createServer(),
    wss = new WebSocketServer({ server });
  const sent: any[] = [];
  wss.on('connection', (ws) =>
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.method === 'initialize')
        ws.send(JSON.stringify({ id: m.id, result: { userAgent: 'pigeon/0.178.0-beta.1 test' } }));
      if (m.method === 'initialized')
        ws.send(
          JSON.stringify({
            id: 900,
            method: 'item/tool/requestUserInput',
            params: { questions: [{ id: 'q', isOther: true }] },
          }),
        );
      if (m.id === 900) sent.push(m);
    }),
  );
  await new Promise<void>((r) => server.listen(sock, r));
  const rpc = new CodexRpc();
  const received = new Promise<void>((r) => rpc.once('request', () => r()));
  try {
    await rpc.connect(sock);
    assert.equal(
      rpc.version,
      '0.178.0-beta.1',
      'a pre-release must not inherit the stable isolation profile',
    );
    await received;
    assert.throws(() => rpc.respond(900, {}));
    assert.throws(() => rpc.send({ id: 900, result: {} }));
    assert.throws(() => rpc.respond(900, { answers: { wrong: { answers: ['Amber'] } } }));
    assert.equal(sent.length, 0);
    rpc.respond(900, { answers: { q: { answers: ['Amber'] } } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.length, 1);
    assert.throws(() => rpc.respond(900, { answers: { q: { answers: ['Teal'] } } }));
  } finally {
    await rpc.close();
    wss.close();
    await new Promise<void>((r) => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});
