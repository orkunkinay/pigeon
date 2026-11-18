import type { CodexAdapter, Session } from '../runtimes/codex/adapter.js';
import type { SessionRecovery } from './recovery.js';
import { RecoveryError } from './recovery-operations.js';
/** Native goal lifecycle is distinct from starting/steering a coding turn. */
export class NativeGoals {
  constructor(
    private adapter: CodexAdapter,
    private recovery: SessionRecovery,
  ) {}
  async set(session: Session, status: 'active' | 'paused') {
    let dispatched = false;
    try {
      const before = (await this.adapter.rpc.call('thread/goal/get', { threadId: session.id }))
        .goal;
      if (!before)
        throw new RecoveryError(
          'NO_GOAL',
          'This session has no native goal. I haven’t created one or started an ordinary turn.',
        );
      if (before.status === status && status === 'paused')
        return { mode: 'goal-already-set', goalStatus: status };
      if (before.status === 'complete')
        throw new RecoveryError(
          'GOAL_COMPLETE',
          'This goal is already complete. I haven’t restarted it.',
        );
      if (status === 'active') {
        if (before.status === 'active') {
          const existing = await this.recovery.inspect(session);
          if (existing.blocked)
            throw new RecoveryError(
              'BLOCKED',
              'The goal is active but waiting for a human request. Resolve that request first.',
            );
          if (existing.loaded) return { mode: 'goal-already-set', goalStatus: 'active' };
        }
        await this.recovery.ensureLoaded(session);
      }
      const current = (await this.adapter.rpc.call('thread/goal/get', { threadId: session.id }))
        .goal;
      if (
        !current ||
        current.createdAt !== before.createdAt ||
        current.objective !== before.objective ||
        current.tokenBudget !== before.tokenBudget
      )
        throw new RecoveryError(
          'GOAL_CHANGED',
          'The native goal changed during this request. I haven’t resumed a different objective.',
        );
      if (current.status === 'complete')
        throw new RecoveryError(
          'GOAL_COMPLETE',
          'The goal completed during recovery. I haven’t restarted it.',
        );
      if (current.status === status) return { mode: 'goal-already-set', goalStatus: status };
      dispatched = true;
      const changed = await this.adapter.rpc.call('thread/goal/set', {
        threadId: session.id,
        status,
        origin: 'user',
      });
      const after = (await this.adapter.rpc.call('thread/goal/get', { threadId: session.id })).goal;
      return {
        mode: 'goal-native',
        goalStatus: after?.status || 'none',
        goalRequested: status,
        goalAccepted: changed.goal?.status === status,
        goalIdentityPreserved:
          !!after &&
          before.createdAt === after.createdAt &&
          before.objective === after.objective &&
          before.tokenBudget === after.tokenBudget,
      };
    } catch (e: any) {
      if (e instanceof RecoveryError) throw e;
      if (dispatched)
        throw new RecoveryError(
          'UNCERTAIN',
          'I couldn’t verify the native goal change. I haven’t sent a substitute chat command or retried it.',
        );
      throw new RecoveryError(
        'GOAL_UNAVAILABLE',
        'Native goal controls are unavailable in this runtime. I haven’t pretended that a normal coding turn resumed the goal.',
      );
    }
  }
}
