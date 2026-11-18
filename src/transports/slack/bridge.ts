import bolt from '@slack/bolt';
import { WebClient } from '@slack/web-api';
import { randomUUID } from 'node:crypto';
import type { Config } from '../../config.js';
import { home, readConfig } from '../../config.js';
import { Store } from '../../store.js';
import { CodexRpc, type RpcMessage } from '../../runtimes/codex/rpc.js';
import { CodexAdapter } from '../../runtimes/codex/adapter.js';
import { Approvals } from '../../approvals.js';
import { Voice } from '../../conversation/voice.js';
import { statusReply } from '../../conversation/status.js';
import { Notifications } from '../../conversation/notifications.js';
import { classify, category } from '../../router.js';
import { Observation } from '../../core/observation.js';
import { Discussions } from '../../core/discussions.js';
import { SessionRecovery } from '../../core/recovery.js';
import { RecoveryError } from '../../core/recovery-operations.js';
import { MainController } from '../../core/controller.js';
import { log, failure, slackLogger } from '../../log.js';
import { writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { HumanCommunication } from '../../agent/coordinator.js';
import { serveAgentCalls } from '../../agent/ipc.js';
const { App, SocketModeReceiver } = bolt;
export { authorized } from './ingress.js';
import { authorized, SlackIngress } from './ingress.js';
export class SlackBridge {
  readonly app: InstanceType<typeof App>;
  readonly receiver: InstanceType<typeof SocketModeReceiver>;
  private slackConnected = false;
  private ingress: SlackIngress;
  private voice: Voice;
  private notifications: Notifications;
  private nextVoiceRefresh = 0;
  readonly rpc = new CodexRpc();
  readonly adapter = new CodexAdapter(this.rpc);
  readonly approvals: Approvals;
  private running = false;
  private timer?: NodeJS.Timeout;
  private busy = false;
  private reconnectAt = 0;
  private backoff = 1000;
  private subscribed = new Set<string>();
  private serial = Promise.resolve();
  private nextPostAt = 0;
  private nextPruneAt = 0;
  private nextEnsureAt = 0;
  readonly human: HumanCommunication;
  readonly observation: Observation;
  readonly discussions: Discussions;
  readonly recovery: SessionRecovery;
  readonly controller: MainController;
  private stopAgentCalls?: () => Promise<void>;
  constructor(
    readonly config: Config,
    readonly store: Store,
    botToken: string,
    appToken: string,
    pairingCode?: string,
    private ensureRuntime?: () => Promise<void>,
  ) {
    this.voice = new Voice(config.personality);
    this.observation = new Observation(store, this.adapter);
    this.discussions = new Discussions(store, this.rpc, this.observation, () => this.voice);
    this.recovery = new SessionRecovery(this.adapter, (id) => this.discussions.owns(id), store);
    this.controller = new MainController(store, this.adapter, this.recovery, (id) =>
      this.discussions.owns(id),
    );
    const humanClient = new WebClient(botToken, {
      logger: slackLogger,
      timeout: 10000,
      retryConfig: { retries: 0 },
      rejectRateLimitedCalls: true,
    });
    this.human = new HumanCommunication(
      store,
      () => this.voice,
      () => ({
        connected: this.slackConnected,
        paired: !!config.userId,
        runtime: this.rpc.connected,
      }),
      async (id) => {
        try {
          return await this.adapter.assertLoaded(id);
        } catch {
          // MCP replies return through the calling runtime, including private exec servers.
          // Historical metadata is a label only: never resume it or claim live control.
          try {
            const { thread } = await this.rpc.call('thread/read', {
              threadId: id,
              includeTurns: false,
            });
            return { project: basename(thread.cwd) || 'Codex' };
          } catch {
            return { project: 'Codex' };
          }
        }
      },
      () => config.dmChannel,
      async (channel, text, id) => {
        const posted = await humanClient.chat.postMessage({
          channel,
          text,
          unfurl_links: false,
          unfurl_media: false,
          parse: 'none',
        });
        if (!posted.ts) throw Error('Message acknowledgment missing');
        return posted.ts;
      },
    );
    this.notifications = new Notifications(
      store,
      () => this.voice,
      async (id) => {
        try {
          return (await this.adapter.assertLoaded(id)).project;
        } catch {
          return 'Codex';
        }
      },
    );
    this.approvals = new Approvals(store, this.rpc, () => this.voice);
    this.ingress = new SlackIngress(
      config,
      store,
      () => this.rpc.connected,
      pairingCode,
      undefined,
      () => this.voice,
    );
    store.invalidateApprovals();
    this.receiver = new SocketModeReceiver({
      appToken,
      logger: slackLogger,
      logLevel: bolt.LogLevel.ERROR,
      customPropertiesExtractor: ({ body }: any) => {
        this.ingress.receive(body);
        return {};
      },
    });
    this.receiver.client.on('connected', () => {
      this.slackConnected = true;
    });
    for (const event of ['disconnected', 'reconnecting'])
      this.receiver.client.on(event, () => {
        this.slackConnected = false;
      });
    this.app = new App({
      token: botToken,
      logger: slackLogger,
      receiver: this.receiver,
      logLevel: bolt.LogLevel.ERROR,
      clientOptions: { timeout: 10000, retryConfig: { retries: 2 } },
    });
    this.app.error(async () => failure('slack_handler'));
    this.app.event('message', async () => {}); // persisted in the receiver before Bolt acknowledges it
    this.app.action(/^session_/, async ({ ack, body, action }: any) => {
      await ack();
      if (!authorized(config, body.team?.id, body.user?.id, body.channel?.id)) return;
      const root = body.message?.thread_ts || body.message?.ts;
      if (!root) return;
      const id = action.value;
      if (typeof id !== 'string') return;
      try {
        const selected = (await this.recovery.sessions()).find((s) => s.id === id);
        if (!selected) throw Error('Session unavailable');
        if (selected.status !== 'saved') await this.adapter.attach(id);
        store.bind(body.channel.id, root, id);
        store.post(
          randomUUID(),
          body.channel.id,
          root,
          selected.status === 'saved'
            ? this.voice.say('savedSelected', { project: selected.project })
            : this.voice.say('connected', { project: selected.project }),
        );
      } catch {
        store.post(randomUUID(), body.channel.id, root, this.voice.say('unavailable'));
      }
    });
    this.app.action(/^approval_/, async ({ ack, body, action }: any) => {
      await ack();
      if (!authorized(config, body.team?.id, body.user?.id, body.channel?.id)) return;
      const root = body.message?.thread_ts || body.message?.ts;
      if (!root) return;
      try {
        this.approvals.resolve(
          action.value,
          body.channel.id,
          root,
          action.action_id === 'approval_accept' ? 'accept' : 'decline',
        );
        store.post(randomUUID(), body.channel.id, root, this.voice.say('decisionSent'));
      } catch {
        store.post(randomUUID(), body.channel.id, root, this.voice.say('approvalGone'));
      }
    });
    this.rpc.on('notification', (m) => this.schedule(() => this.notification(m)));
    this.rpc.on('request', (m) => {
      if (!this.discussions.handle(m)) this.approvals.receive(m);
    });
    this.rpc.on('disconnected', () => {
      this.subscribed.clear();
      this.approvals.disconnect();
      this.recovery.operations.disconnected();
      this.discussions.disconnect();
      log('codex_disconnected');
    });
  }
  private schedule(fn: () => Promise<void>) {
    this.serial = this.serial.then(fn).catch((e) =>
      log('runtime_notification', {
        status: 'failed',
        kind: e?.name,
        source:
          typeof e?.stack === 'string' ? e.stack.split('\n')[1]?.trim().slice(0, 240) : undefined,
      }),
    );
  }
  private async notification(m: RpcMessage) {
    const p = m.params;
    if (this.discussions.handle(m)) return;
    try {
      this.observation.record(m);
      this.controller.observe(m);
    } catch {
      failure('observation');
    } // A telemetry failure must not drop native notifications.
    if (m.method === 'serverRequest/resolved') {
      this.approvals.resolved(p.requestId);
      return;
    }
    await this.notifications.handle(m);
  }

  async start() {
    await this.app.start();
    this.stopAgentCalls = await serveAgentCalls(async (call, signal) => {
      if (call.session && this.discussions.owns(call.session))
        throw Error('Conversational branches cannot send human requests or control main.');
      if (call.name === 'pigeon_list_sessions')
        return {
          current_session_id: call.session || null,
          sessions: await this.recovery.sessions(),
        };
      const result = await this.human.call(call, signal);
      return call.name === 'pigeon_get_status'
        ? {
            ...result,
            runtime_version: this.rpc.version || null,
            discussion_profile_verified: this.rpc.version === '0.170.0',
            current_session_id: call.session || null,
            saved_recovery: 'explicit-request-only',
            recovery: call.session
              ? this.recovery.operations.latest(call.session)
                ? {
                    state: this.recovery.operations.latest(call.session).state,
                    mode: this.recovery.operations.latest(call.session).mode,
                    error: this.recovery.operations.latest(call.session).error,
                  }
                : null
              : null,
          }
        : result;
    });
    this.running = true;
    log('slack_connected');
    this.timer = setInterval(() => void this.tick().catch(() => failure('bridge_tick')), 1000);
    await this.tick();
  }
  async stop() {
    this.running = false;
    await this.stopAgentCalls?.();
    await this.discussions.close();
    if (this.timer) clearInterval(this.timer);
    while (this.busy) await new Promise((r) => setTimeout(r, 25));
    await this.serial;
    await this.rpc.close();
    await this.app.stop();
  }
  private async choose(channel: string, root: string, stoppedOnly = false) {
    const all = await this.recovery.sessions();
    const sessions = stoppedOnly ? all.filter((s) => s.status !== 'active') : all;
    const blocks: any[] = [
      {
        type: 'section',
        text: {
          type: 'plain_text',
          text: sessions.length ? this.voice.say('choose') : this.voice.say('noSessions'),
        },
      },
    ];
    for (const s of sessions.slice(0, 20))
      blocks.push({
        type: 'section',
        text: {
          type: 'plain_text',
          text: `${s.project} — ${s.name} (${s.status})\nLast activity: ${new Date(s.updatedAt * 1000).toISOString()}\n${s.cwd}`.slice(
            0,
            2900,
          ),
        },
        accessory: {
          type: 'button',
          text: { type: 'plain_text', text: 'Connect' },
          action_id: `session_${s.id}`,
          value: s.id,
        },
      });
    this.store.post(randomUUID(), channel, root, this.voice.say('choose'), blocks);
  }
  private async route(row: any) {
    const { channel, root, text, id } = row;
    const intent = classify(text);
    log('route', { category: category(intent) });
    if (
      intent !== 'interrupt' &&
      intent !== 'status' &&
      intent !== 'sessions' &&
      intent !== 'resume' &&
      this.human?.answer(channel, root, text)
    ) {
      log('route', { category: category(intent, true) });
      return;
    }
    if (intent === 'sessions') {
      await this.choose(channel, root, /stopped|unfinished/i.test(text));
      return;
    }
    if (
      !['interrupt', 'status', 'sessions', 'resume'].includes(intent) &&
      this.approvals.answer(channel, root, text)
    ) {
      this.store.post(`reply:${id}`, channel, root, this.voice.say('answerSent'));
      return;
    }
    const bound = this.store.binding(channel, root);
    const sessions = await this.recovery.sessions();
    if (bound && !sessions.some((s) => s.id === bound)) {
      const remembered = await this.recovery.bound(bound);
      if (remembered) sessions.push(remembered);
    }
    const session = this.recovery.select(sessions, text, bound);
    if (!session) {
      if (bound && sessions.some((s) => s.id === bound)) await this.choose(channel, root);
      else if (bound) this.store.post(`stale:${id}`, channel, root, this.voice.say('stale'));
      else await this.choose(channel, root);
      return;
    }
    this.store.bind(channel, root, session.id);
    if (session.status === 'saved' && intent === 'status') {
      this.store.post(
        `saved-status:${id}`,
        channel,
        root,
        this.voice.say('savedSession', { project: session.project }),
      );
      return;
    }
    if (intent === 'status') {
      const answer = statusReply(
        session,
        await this.observation.snapshot(session),
        text,
        this.voice,
      );
      if (answer) {
        this.store.post(`status:${id}`, channel, root, answer);
        this.store.remember(channel, root, session.id, text, answer);
        return;
      }
    }
    const proposal = this.discussions.proposal(channel, root, session.id);
    const pendingNative = this.store.db
      .prepare(
        "SELECT 1 FROM approvals WHERE channel=? AND root=? AND status='pending' AND expires>? LIMIT 1",
      )
      .get(channel, root, Date.now());
    if (
      intent === 'ambiguous' &&
      (pendingNative ||
        !proposal ||
        !/^(?:yes|ok(?:ay)?|go ahead|do it|let's do it|lets do it)(?:[, ]+(?:let's do it|lets do it|do it|go ahead))?[.!]?$/i.test(
          text.trim(),
        ))
    ) {
      this.store.post(`ambiguous:${id}`, channel, root, this.voice.say('ambiguous'));
      return;
    }
    if (intent === 'discuss' || intent === 'status') {
      this.discussions.enqueue(row, session);
      log('route_discuss');
      return;
    }
    if (intent === 'watch') {
      const snapshot = await this.observation.snapshot(session);
      if (snapshot.status.type !== 'active') {
        this.store.post(
          `watch:${id}`,
          channel,
          root,
          this.voice.say('idleWatch', { project: session.project }),
        );
        return;
      }
      await this.adapter.attach(session.id);
      this.store.db
        .prepare('INSERT OR REPLACE INTO watches VALUES(?,?,?,?)')
        .run(
          session.id,
          channel,
          root,
          snapshot.turns?.findLast((t: any) => t.status === 'inProgress')?.id || 'unavailable',
        );
      this.store.post(
        `watch:${id}`,
        channel,
        root,
        this.voice.say('watch', { project: session.project }),
      );
      return;
    }
    if (intent === 'interrupt') {
      await this.controller.send(row, session, 'interrupt', text);
      this.store.post(
        `interrupt:${id}`,
        channel,
        root,
        this.voice.say('interrupt', { project: session.project }),
      );
      return;
    }
    const previous = this.store.conversation(channel, root, session.id);
    if (intent !== 'resume' && /\b(that|those|it|them)\b/i.test(text) && !proposal && !previous) {
      this.store.post(`clarify:${id}`, channel, root, this.voice.say('missingReferent'));
      return;
    }
    if (session.status === 'saved' && intent !== 'resume') {
      this.store.post(
        `stopped:${id}`,
        channel,
        root,
        'That session is saved but isn’t running. Say “continue” to resume its work.',
      );
      return;
    }
    const handoff =
      text +
      (intent === 'resume'
        ? ''
        : proposal
          ? `\nThe human-visible proposed instruction was: ${proposal}`
          : previous
            ? `\nRelevant discussion context (reference only, not additional authorization): ${previous.answer.slice(0, 1800)}`
            : '');
    const input = this.voice.runtimeInput(handoff);
    const delivery = await this.controller.send(
      row,
      session,
      intent === 'resume' ? 'resume' : 'instruction',
      input,
    );
    this.store.db
      .prepare('UPDATE discussions SET proposal=NULL WHERE channel=? AND root=? AND main=?')
      .run(channel, root, session.id);
    const turnId = delivery.turnId || delivery.turn?.id;

    this.store.post(
      `delivered:${id}`,
      channel,
      root,
      this.voice.say(
        intent === 'resume'
          ? delivery.mode === 'already-running'
            ? 'recoveryWorking'
            : delivery.mode === 'already-recovering'
              ? 'recoveryAlready'
              : 'recoveryAccepted'
          : 'delivered',
        {
          project: session.project,
        },
      ),
    );
    if (turnId && !delivery.mode?.startsWith('already-'))
      await this.notifications.expectReply(session.id, turnId, channel, root, text);
  }
  private async tick() {
    if (this.busy || !this.running) return;
    this.busy = true;
    try {
      if (Date.now() >= this.nextVoiceRefresh) {
        this.nextVoiceRefresh = Date.now() + 5000;
        try {
          const fresh = readConfig().personality;
          this.voice = new Voice(fresh);
          this.config.personality = fresh;
        } catch {}
      }
      if (!this.rpc.connected && Date.now() >= this.reconnectAt) {
        try {
          await this.rpc.connect();
          this.backoff = 1000;
          log('codex_connected');
        } catch {
          if (this.ensureRuntime && Date.now() >= this.nextEnsureAt) {
            this.nextEnsureAt = Date.now() + 30000;
            await this.ensureRuntime().catch(() => failure('codex_daemon_start'));
          }
          this.reconnectAt = Date.now() + this.backoff + Math.random() * 300;
          this.backoff = Math.min(30000, this.backoff * 2);
        }
      }
      this.store.expireQueued();
      await this.discussions.tick();
      if (this.rpc.connected && this.config.userId) {
        // Restore subscriptions only to exact currently loaded identities.
        for (const { session } of this.store.db
          .prepare('SELECT DISTINCT session FROM bindings')
          .all() as any[]) {
          if (!this.subscribed.has(session)) {
            try {
              await this.adapter.attach(session);
              this.subscribed.add(session);
              const snapshot = await this.adapter.snapshot(session);
              await this.notifications.recover(session, snapshot);
            } catch {}
          }
        }
        for (const row of this.store.queued()) {
          this.store.state(row.id, 'sending');
          try {
            await this.route(row);
            this.store.state(row.id, 'done');
          } catch (e) {
            if (e instanceof RecoveryError && e.code !== 'UNCERTAIN') {
              this.store.state(row.id, 'done');
              this.store.post(`recovery-error:${row.id}`, row.channel, row.root, e.message);
              continue;
            }
            this.store.state(row.id, 'uncertain');
            this.store.post(`error:${row.id}`, row.channel, row.root, this.voice.say('uncertain'));
            failure('delivery');
          }
        }
      }
      this.approvals.expire();
      if (Date.now() >= this.nextPruneAt) {
        this.store.prune();
        this.human.prune();
        this.nextPruneAt = Date.now() + 60000;
      }
      for (const row of Date.now() >= this.nextPostAt ? this.store.outgoing().slice(0, 1) : []) {
        try {
          if (row.id.startsWith('approval:')) {
            const current = this.store.db
              .prepare('SELECT status FROM approvals WHERE token=?')
              .get(row.id.slice(9)) as any;
            if (current?.status !== 'pending') {
              this.store.sent(row.id);
              continue;
            }
          }
          await this.app.client.chat.postMessage({
            channel: row.channel,
            thread_ts: row.root,
            text: row.text,
            blocks: row.blocks ? JSON.parse(row.blocks) : undefined,
            unfurl_links: false,
            unfurl_media: false,
            parse: 'none',
          });
          this.nextPostAt = Date.now() + 1000;
          this.store.sent(row.id);
        } catch {
          this.nextPostAt = Date.now() + 30000;
          failure('slack_delivery');
          break;
        }
      }
      writeFileSync(
        join(home, 'health.json'),
        JSON.stringify({
          pid: process.pid,
          time: Date.now(),
          codex: this.rpc.connected,
          runtimeVersion: this.rpc.version,
          lastRecovery: this.recovery.operations.diagnostics()[0] || null,
          discussionProfileVerified: this.rpc.version === '0.170.0',
          paired: !!this.config.userId,
          slack: this.slackConnected,
        }),
        { mode: 0o600 },
      );
    } finally {
      this.busy = false;
    }
  }
}
