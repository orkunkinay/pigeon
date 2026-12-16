import { discussionVerified } from '../../core/compatibility.js';
import { CompatibilityNotices } from './compatibility.js';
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
import { classify, category, goalControl, affirmative } from '../../router.js';
import { Observation } from '../../core/observation.js';
import { Discussions } from '../../core/discussions.js';
import { SessionRecovery } from '../../core/recovery.js';
import { Selectors } from './selectors.js';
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
class DiscoveryFailure extends Error {}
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
  readonly selectors: Selectors;
  private readonly compatibility: CompatibilityNotices;
  private botUser?: string;
  private promptClient: WebClient;
  private nextHistoryAt = 0;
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
    this.selectors = new Selectors(store);
    this.compatibility = new CompatibilityNotices(store);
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
    this.promptClient = humanClient;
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
      clientOptions: { timeout: 10000, retryConfig: { retries: 2 }, rejectRateLimitedCalls: true },
    });
    this.app.error(async () => failure('slack_handler'));
    this.app.event('message', async () => {}); // persisted in the receiver before Bolt acknowledges it
    this.app.action(/^session_/, async ({ ack, body, action }: any) => {
      await ack();
      if (!authorized(config, body.team?.id, body.user?.id, body.channel?.id)) return;
      const root = body.message?.thread_ts || body.message?.ts;
      if (!root) return;
      try {
        const { row, option } = this.selectors.resolve(action.value, body.channel.id, root);
        if (option.project || option.offset) {
          this.selectors.finish(row.id, 'Choose a session in the next message.');
          await this.choose(
            body.channel.id,
            root,
            option.stoppedOnly,
            option.project,
            option.offset,
          );
          return;
        }
        const selected = (await this.recovery.sessions()).find((s) => s.id === option.session);
        if (!selected) throw Error('Session unavailable');
        if (selected.status !== 'saved') await this.adapter.attach(selected.id);
        const text = this.voice.say(selected.status === 'saved' ? 'savedSelected' : 'connected', {
          project: selected.project,
        });
        if (body.message?.ts && !row.ts) this.selectors.sent(row.id, body.message.ts);
        // Only pending read-only questions resume automatically; delayed execution controls never do.
        this.selectors.connect(row.id, selected.id, text);
      } catch {
        // Old unversioned controls can only be retired, never silently rebind a conversation.
        if (body.message?.ts)
          this.selectors.edit(
            `expired:${body.message.ts}`,
            body.channel.id,
            body.message.ts,
            'This selection expired. Send “sessions” if you want to change this thread’s session.',
          );
      }
    });
    this.app.action(/^approval_/, async ({ ack, body, action }: any) => {
      await ack();
      if (!authorized(config, body.team?.id, body.user?.id, body.channel?.id)) return;
      const root = body.message?.thread_ts || body.message?.ts;
      if (!root) return;
      try {
        if (!['approval_accept', 'approval_decline'].includes(action.action_id))
          throw Error('Unknown action');
        this.approvals.resolve(
          action.value,
          body.channel.id,
          root,
          action.action_id === 'approval_accept' ? 'accept' : 'decline',
        );
        store.post(randomUUID(), body.channel.id, root, this.voice.say('nativeUncertain'));
      } catch {
        store.post(randomUUID(), body.channel.id, root, this.voice.say('approvalGone'));
      }
    });
    this.rpc.on('notification', (m) => {
      if (m.method === 'serverRequest/resolved')
        this.approvals.resolved(m.params?.requestId, m.params?.threadId);
      if (m.method === 'thread/closed') this.subscribed.delete(m.params?.threadId);
      this.schedule(() => this.notification(m));
    });
    this.rpc.on('request', (m) => {
      if (!this.discussions.handle(m)) this.approvals.receive(m);
    });
    this.rpc.on('disconnected', (details) => {
      this.subscribed.clear();
      this.approvals.disconnect();
      this.recovery.operations.disconnected();
      this.discussions.disconnect();
      log('codex_disconnected', details);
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
      let nativeGoal: any;
      if (call.name === 'pigeon_get_status' && call.session) {
        try {
          const response = await this.rpc.call('thread/goal/get', { threadId: call.session });
          nativeGoal = {
            available: true,
            status: response.goal?.status || 'none',
            observedAt: new Date().toISOString(),
          };
        } catch {
          nativeGoal = { available: false, status: 'unknown' };
        }
      }
      return call.name === 'pigeon_get_status'
        ? {
            ...result,
            runtime_version: this.rpc.version || null,
            discussion_profile_verified: discussionVerified(this.rpc.version),
            current_session_id: call.session || null,
            native_goal: nativeGoal || null,
            arbitration: {
              native: 'closure-only; winner unavailable',
              mcp: 'Slack-only; no native local answer path',
            },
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
  private async choose(
    channel: string,
    root: string,
    stoppedOnly = false,
    project?: string,
    offset = 0,
  ) {
    const all = await this.recovery.sessions().catch(() => {
      throw new DiscoveryFailure();
    });
    const sessions = stoppedOnly ? all.filter((s) => s.status !== 'active') : all;
    this.selectors.create(
      channel,
      root,
      sessions,
      this.voice.say(sessions.length ? 'choose' : 'noSessions'),
      project,
      offset,
      stoppedOnly,
    );
  }
  private async hydrate(channel: string, root: string, session: string) {
    const done = this.store.db
      .prepare('SELECT * FROM conversation_sync WHERE channel=? AND root=? AND session=?')
      .get(channel, root, session) as any;
    if (done && !done.cursor) return;
    if (Date.now() < this.nextHistoryAt) return;
    if (
      this.store.db
        .prepare(
          'SELECT 1 FROM conversation_events WHERE channel=? AND root=? AND session IS NOT NULL AND session<>? LIMIT 1',
        )
        .get(channel, root, session)
    )
      return;
    this.nextHistoryAt = Date.now() + 2500;
    // Only the authorized paired DM and its exact, proven session-bound root are read.
    if (channel !== this.config.dmChannel || this.store.binding(channel, root) !== session) return;
    try {
      if (!this.botUser) this.botUser = (await this.app.client.auth.test()).user_id;
      const result = await this.app.client.conversations.replies({
        channel,
        ts: root,
        limit: 15,
        cursor: done?.cursor || undefined,
      });
      for (const m of result.messages || []) {
        if (!m.ts || !m.text || ![this.config.userId, this.botUser].includes(m.user)) continue;
        const selector =
          m.user === this.botUser &&
          (m.blocks || []).some(
            (b: any) =>
              b.accessory?.action_id?.startsWith('session_') ||
              b.elements?.some((e: any) => e.action_id?.startsWith('session_')),
          );
        if (selector) {
          if (
            this.store.db
              .prepare('SELECT 1 FROM selectors WHERE channel=? AND root=? AND ts=?')
              .get(channel, root, m.ts)
          )
            continue;
          this.selectors.edit(
            `legacy:${m.ts}`,
            channel,
            m.ts,
            'Connected to this conversation’s session. Send “sessions” to switch.',
          );
          continue;
        }
        this.store.conversations.record({
          id: `slack:${channel}:${m.ts}`,
          channel,
          root,
          session,
          source: m.user === this.botUser ? 'pigeon_history' : 'human',
          text: m.text,
          state: m.user === this.botUser ? 'delivered' : 'received',
          ts: m.ts,
          created: Math.round(Number(m.ts) * 1000),
        });
      }
      this.store.db
        .prepare(
          'INSERT OR REPLACE INTO conversation_sync(channel,root,session,updated,cursor) VALUES(?,?,?,?,?)',
        )
        .run(channel, root, session, Date.now(), result.response_metadata?.next_cursor || null);
    } catch (e: any) {
      this.nextHistoryAt = Date.now() + Math.max(2500, Number(e.retryAfter || 30) * 1000);
      /* Journal remains usable; retry backfill later, never infer missing history. */
    }
  }
  private async route(row: any) {
    const { channel, root, text, id } = row;
    let intent = classify(text);
    let request = text;
    log('route', { category: category(intent) });
    if (this.approvals.answer(channel, root, text)) return;
    if (this.human?.answer(channel, root, text)) {
      log('route', { category: category(intent, true) });
      return;
    }
    if (intent === 'sessions') {
      await this.choose(channel, root, /stopped|unfinished/i.test(text));
      return;
    }
    const bound = this.store.binding(channel, root);
    const checkBinding = () => {
      if ((this.store.binding(channel, root) ?? null) !== row.target)
        throw new RecoveryError(
          'STALE',
          'This thread changed sessions. Nothing was sent. Check the session and send again.',
        );
    };
    checkBinding();
    if (!bound && !['discuss', 'status', 'sessions'].includes(intent)) {
      const source = this.store.db
        .prepare("SELECT ts FROM conversation_events WHERE id=? AND source='human'")
        .get(`slack:${id}`) as any;
      if (!source || source.ts !== root) {
        await this.choose(channel, root);
        return;
      }
    }
    // An established conversation resolves by identity, never by quoted project names.
    const switching =
      /^(?:please\s+)?(?:switch|connect|change)(?:\s+(?:me|this thread|session|project))*\s+to\s+/i.test(
        text.trim(),
      );
    const sessions =
      !bound || switching
        ? await this.recovery.sessions().catch(() => {
            throw new DiscoveryFailure();
          })
        : [];
    let session =
      bound && !switching
        ? await this.recovery.bound(bound).catch(() => {
            throw new DiscoveryFailure();
          })
        : this.recovery.select(
            sessions,
            text.replace(/^(?:please\s+)?(?:switch|connect|change).*?\bto\s+/i, ''),
          );
    if (switching) {
      await this.choose(channel, root);
      return;
    }
    if (!session) {
      if (bound && sessions.some((s) => s.id === bound)) await this.choose(channel, root);
      else if (bound) this.store.post(`stale:${id}`, channel, root, this.voice.say('stale'));
      else await this.choose(channel, root);
      if (['discuss', 'status'].includes(intent)) this.store.state(id, 'awaiting_selection');
      return;
    }
    if (bound && intent === 'resume') {
      const target =
        /^(?:please\s+)?(?:continue|resume|restart)(?:\s+working\s+on)?\s+([\w-]+)[.!]?$/i.exec(
          text.trim(),
        )?.[1];
      if (
        target &&
        !['it', 'working', 'work', 'tests', 'testing', 'session', 'the', 'my', 'again'].includes(
          target.toLowerCase(),
        ) &&
        target.toLowerCase() !== session.project.toLowerCase()
      ) {
        const other = (await this.recovery.sessions()).filter(
          (s) => s.project.toLowerCase() === target.toLowerCase(),
        );
        if (other.length) {
          this.store.post(
            `switch-needed:${id}`,
            channel,
            root,
            `This thread is connected to ${session.project}. Choose a session to switch; I haven’t sent your continuation.`,
          );
          await this.choose(channel, root, false, other.length === 1 ? other[0].cwd : undefined);
          return;
        }
      }
    }
    checkBinding();
    this.store.bind(channel, root, session.id);
    row.target = session.id;
    this.store.db.prepare('UPDATE inbox SET target=? WHERE id=?').run(session.id, id);
    await this.hydrate(channel, root, session.id);
    checkBinding();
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
    if (intent === 'ambiguous') {
      const last = this.discussions.handoffs.latest(channel, root, session.id);
      if (
        !pendingNative &&
        !proposal &&
        affirmative(text) &&
        last &&
        ['delivered', 'sending', 'uncertain'].includes(last.state)
      ) {
        this.store.post(
          `handoff-state:${id}`,
          channel,
          root,
          this.voice.say(
            last.state === 'delivered'
              ? 'handoffDelivered'
              : last.state === 'sending'
                ? 'handoffSending'
                : 'handoffUncertain',
            { project: session.project },
          ),
        );
        return;
      }
      if (pendingNative || !proposal || !affirmative(text)) {
        this.store.post(`ambiguous:${id}`, channel, root, this.voice.say('ambiguous'));
        return;
      }
      request = this.discussions.handoffs.claim(channel, root, session.id, id);
      intent = goalControl(request) || 'instruction';
    }
    const deliver = async (
      kind: 'instruction' | 'resume' | 'interrupt' | 'goal_resume' | 'goal_pause',
      input: string,
    ) => {
      try {
        this.discussions.handoffs.start(
          channel,
          root,
          session.id,
          kind === 'goal_resume' ? '/goal resume' : kind === 'goal_pause' ? '/goal pause' : request,
          id,
        );
        const result = await this.controller.send(row, session, kind, input);
        this.discussions.handoffs.result(id, 'delivered');
        return result;
      } catch (e) {
        this.discussions.handoffs.result(
          id,
          e instanceof RecoveryError && e.code !== 'UNCERTAIN' ? 'failed' : 'uncertain',
        );
        throw e;
      }
    };
    if (intent === 'goal_resume' || intent === 'goal_pause') {
      const result = await deliver(intent, request);
      this.store.db
        .prepare('UPDATE discussions SET proposal=NULL WHERE channel=? AND root=? AND main=?')
        .run(channel, root, session.id);
      const expected = intent === 'goal_resume' ? 'active' : 'paused';
      this.store.post(
        `goal:${id}`,
        channel,
        root,
        this.voice.say(
          result.goalStatus !== expected || result.goalIdentityPreserved === false
            ? 'goalObserved'
            : intent === 'goal_pause'
              ? 'goalPaused'
              : result.mode === 'goal-already-set'
                ? 'goalAlreadyActive'
                : 'goalActive',
          { project: session.project, status: result.goalStatus },
        ),
      );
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
      await deliver('interrupt', request);
      this.store.post(
        `interrupt:${id}`,
        channel,
        root,
        this.voice.say('interrupt', { project: session.project }),
      );
      return;
    }
    const previous = this.store.conversation(channel, root, session.id);
    if (
      intent !== 'resume' &&
      /\b(that|those|it|them)\b/i.test(request) &&
      !proposal &&
      !previous
    ) {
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
      request +
      (intent === 'resume' || request !== text
        ? ''
        : previous
          ? `\nRelevant discussion context (reference only, not additional authorization): ${previous.answer.slice(0, 1800)}`
          : '');
    const input = this.voice.runtimeInput(handoff);
    const delivery = await deliver(intent === 'resume' ? 'resume' : 'instruction', input);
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
  private async restoreSubscriptions() {
    const loaded = new Set(await this.adapter.loadedIds());
    for (const id of this.subscribed) if (!loaded.has(id)) this.subscribed.delete(id);
    for (const { session } of this.store.db
      .prepare('SELECT DISTINCT session FROM bindings')
      .all() as any[]) {
      if (!this.rpc.connected) break;
      if (!loaded.has(session) || this.subscribed.has(session)) continue;
      try {
        await this.adapter.attach(session);
        this.subscribed.add(session);
        const snapshot = await this.adapter.snapshot(session);
        await this.notifications.recover(session, snapshot);
      } catch {
        failure('subscription_restore');
      }
    }
  }
  private async drainInbox() {
    for (const row of this.store.queued(!this.rpc.connected)) {
      const { id, channel, root, text } = row;
      if (row.created <= Date.now() - 300000) {
        this.store.expireQueued();
        continue;
      }
      const local = this.store.isHumanRoot(channel, root);
      if (!this.rpc.connected && !local) {
        if (classify(text) === 'interrupt') {
          this.store.state(id, 'failed');
          this.store.post('offline-stop:' + id, channel, root, this.voice.say('offlineStop'));
        } else this.store.post('queued:' + id, channel, root, this.voice.say('queued'));
        continue;
      }

      this.store.state(id, 'sending');
      try {
        await this.route(row);
        this.store.discardQueueNotice(id);
        this.store.db
          .prepare("UPDATE inbox SET status='done',text=NULL WHERE id=? AND status='sending'")
          .run(id);
      } catch (e) {
        if (!(e instanceof DiscoveryFailure)) this.store.discardQueueNotice(id);
        if (e instanceof RecoveryError && e.code !== 'UNCERTAIN') {
          this.store.state(id, 'failed');
          this.store.post('recovery-error:' + id, channel, root, e.message);
          continue;
        }
        if (e instanceof DiscoveryFailure && classify(text) === 'interrupt') {
          this.store.state(id, 'failed');
          this.store.post('offline-stop:' + id, channel, root, this.voice.say('offlineStop'));
          continue;
        }
        if (e instanceof DiscoveryFailure) {
          this.store.state(id, 'queued');
          this.store.post('queued:' + id, channel, root, this.voice.say('queued'));
          failure('session_discovery');
          continue;
        }
        this.store.state(id, 'uncertain');
        this.store.post('error:' + id, channel, root, this.voice.say('uncertain'));
        failure('delivery');
      }
    }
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
      let currentNotice: string | null | undefined;
      if (this.rpc.connected) {
        try {
          currentNotice = this.compatibility.observe(this.config, this.rpc.version, this.voice);
        } catch {
          failure('compatibility_notice');
        }
      }
      this.store.expireQueued();
      if (this.config.userId) await this.drainInbox();
      if (Date.now() >= this.nextHistoryAt) {
        const pending = this.store.db
          .prepare(
            'SELECT conversation_sync.* FROM conversation_sync JOIN bindings USING(channel,root,session) WHERE cursor IS NOT NULL ORDER BY updated LIMIT 1',
          )
          .get() as any;
        if (pending) await this.hydrate(pending.channel, pending.root, pending.session);
      }
      await this.discussions.tick();
      if (this.rpc.connected && this.config.userId) {
        await this.restoreSubscriptions().catch(() => failure('subscription_refresh'));
      }
      this.approvals.expire();
      await this.approvals.reconcile();
      if (Date.now() >= this.nextPruneAt) {
        this.store.prune();
        this.human.prune();
        this.nextPruneAt = Date.now() + 60000;
      }
      for (const edit of Date.now() >= this.nextPostAt ? this.approvals.edits() : []) {
        try {
          await this.app.client.chat.update({
            channel: edit.channel,
            ts: edit.ts,
            text: edit.text,
            blocks: [],
          });
          this.approvals.edited(edit.token, edit.desired);
          this.nextPostAt = Date.now() + 1000;
        } catch {
          this.nextPostAt = Date.now() + 30000;
          failure('native_edit');
          break;
        }
      }
      for (const edit of Date.now() >= this.nextPostAt ? this.selectors.edits() : []) {
        try {
          await this.app.client.chat.update({
            channel: edit.channel,
            ts: edit.ts,
            text: edit.text,
            blocks: [],
          });
          this.selectors.edited(edit.id);
          this.nextPostAt = Date.now() + 1000;
        } catch {
          this.nextPostAt = Date.now() + 30000;
          failure('selector_edit');
        }
      }
      for (const row of Date.now() >= this.nextPostAt
        ? this.store
            .outgoing()
            .filter(
              (row) =>
                !row.id.startsWith('compatibility:') ||
                (this.rpc.connected &&
                  row.id === currentNotice &&
                  row.channel === this.config.dmChannel),
            )
            .slice(0, 1)
        : []) {
        try {
          if (row.id.startsWith('approval:')) {
            const current = this.store.db
              .prepare('SELECT status FROM approvals WHERE token=?')
              .get(row.id.slice(9)) as any;
            if (current?.status !== 'pending') {
              this.store.discard(row.id);
              continue;
            }
          }
          const posted = await (
            row.id.startsWith('approval:') ? this.promptClient : this.app.client
          ).chat.postMessage({
            channel: row.channel,
            thread_ts: row.root || undefined,
            text: row.text,
            blocks: row.blocks ? JSON.parse(row.blocks) : undefined,
            unfurl_links: false,
            unfurl_media: false,
            parse: 'none',
          });
          this.nextPostAt = Date.now() + 1000;
          if (row.id.startsWith('approval:') && posted.ts)
            this.approvals.posted(row.id.slice(9), posted.ts);
          this.store.sent(row.id, posted.ts);
          if (row.id.startsWith('selector:') && posted.ts)
            this.selectors.sent(row.id.slice(9), posted.ts);
        } catch {
          if (row.id.startsWith('approval:')) {
            this.approvals.postFailed(row.id.slice(9));
            this.store.discard(row.id);
          }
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
          discussionProfileVerified: discussionVerified(this.rpc.version),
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
