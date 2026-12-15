import { basename } from 'node:path';
import { CodexRpc } from './rpc.js';
export interface Session {
  id: string;
  name: string;
  project: string;
  cwd: string;
  status: string;
  updatedAt: number;
  source: unknown;
  threadSource?: string;
}
export class CodexAdapter {
  eventSnapshot?: (id: string, metadata: any) => any;
  constructor(public rpc: CodexRpc) {}
  async loadedIds() {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.rpc.call('thread/loaded/list', { limit: 100, cursor });
      ids.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return ids;
  }
  async sessions(): Promise<Session[]> {
    const ids = await this.loadedIds();
    const sessions: Session[] = [];
    for (const id of ids) {
      try {
        const { thread: t } = await this.rpc.call('thread/read', {
          threadId: id,
          includeTurns: false,
        });
        if (
          t.id !== id ||
          t.ephemeral ||
          t.parentThreadId ||
          typeof t.source === 'object' ||
          t.status.type === 'notLoaded' ||
          t.threadSource === 'pigeon-discussion'
        )
          continue;
        sessions.push({
          id: t.id,
          name: t.name || basename(t.cwd),
          project: basename(t.cwd),
          cwd: t.cwd,
          status: t.status.type,
          updatedAt: t.updatedAt,
          source: t.source,
          threadSource: t.threadSource,
        });
      } catch (e: any) {
        if (this.rpc.connected === false || typeof e.code !== 'number') throw e;
        /* a session can unload during discovery */
      }
    }
    return sessions;
  }
  async assertLoaded(id: string) {
    const session = (await this.sessions()).find((s) => s.id === id);
    if (!session)
      throw new Error(
        'This session is no longer loaded in the connected runtime. Open it in Codex and select it again.',
      );
    return session;
  }
  async attach(id: string) {
    await this.assertLoaded(id);
    // No overrides: joining a live thread must preserve its permissions and instructions.
    return this.rpc.call('thread/resume', { threadId: id, excludeTurns: true });
  }
  async snapshot(id: string, allowSaved = false, detailed = false) {
    if (!allowSaved) await this.assertLoaded(id);
    const { thread } = await this.rpc.call('thread/read', { threadId: id, includeTurns: false });
    try {
      const params = {
        threadId: id,
        limit: 1,
        sortDirection: 'desc',
        itemsView: 'summary',
      };
      const full = detailed
        ? await readHistory(this.rpc, 'thread/turns/list', { ...params, itemsView: 'full' }).catch(
            () => undefined,
          )
        : undefined;
      const page = full ?? (await this.rpc.call('thread/turns/list', params));
      thread.observationLimited = !full;
      thread.turns = page.data.slice().reverse();
    } catch (e: any) {
      if (e.code !== -32601) throw e;
      // Legacy history mode exposes turns through read, not the paginated endpoint.
      try {
        return (await readHistory(this.rpc, 'thread/read', { threadId: id, includeTurns: true }))
          .thread;
      } catch (readError: any) {
        if (readError.code !== -32601) throw readError;
        return (
          this.eventSnapshot?.(id, thread) || { ...thread, turns: [], observationLimited: true }
        );
      }
    }
    return thread;
  }
  async deliver(
    id: string,
    text: string,
    messageId: string,
    options: { requireIdle?: boolean } = {},
  ) {
    await this.attach(id);
    const thread = await this.snapshot(id);
    const active = thread.turns?.findLast((t: any) => t.status === 'inProgress');
    const input = [{ type: 'text', text, text_elements: [] }];
    // A steer race fails explicitly; never retry it as a new turn.
    if (active && options.requireIdle)
      throw new Error('Session became active; continuation was not sent.');
    if (active)
      return {
        mode: 'steered',
        ...(await this.rpc.call('turn/steer', {
          threadId: id,
          expectedTurnId: active.id,
          input,
          clientUserMessageId: messageId,
        })),
      };
    if (thread.status.type === 'active')
      throw new Error(
        'The runtime is busy but its active turn is unavailable. Message was not sent.',
      );
    return {
      mode: 'started',
      ...(await this.rpc.call('turn/start', {
        threadId: id,
        input,
        clientUserMessageId: messageId,
      })),
    };
  }
  async interrupt(id: string) {
    const t = await this.snapshot(id);
    const active = t.turns?.findLast((t: any) => t.status === 'inProgress');
    if (!active) throw new Error('No active turn to interrupt.');
    await this.rpc.call('turn/interrupt', { threadId: id, turnId: active.id });
    return { turnId: active.id };
  }
}

export function readHistory(
  rpc: CodexRpc,
  method: 'thread/read' | 'thread/turns/list',
  params: unknown,
) {
  return rpc.history ? rpc.history(method, params) : rpc.call(method, params);
}
