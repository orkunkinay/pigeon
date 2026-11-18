import { basename } from 'node:path';
import { tmpdir } from 'node:os';
/** Explicit producer tags plus a narrow migration for Pigeon's pre-registry disposable fixtures. */
export function internalPurpose(t: {
  id: string;
  cwd: string;
  threadSource?: string;
  ephemeral?: boolean;
  parentThreadId?: string;
}): string | undefined {
  if (t.threadSource === 'pigeon-discussion') return 'discussion';
  if (['pigeon-integration-main', 'pigeon-recovery-test'].includes(t.threadSource || ''))
    return 'test';
  const path = t.cwd?.replace(/^\/private\//, '/');
  const temp = tmpdir().replace(/^\/private\//, '/');
  if (
    path &&
    (path.startsWith(temp + '/') || path.startsWith('/tmp/')) &&
    /^pigeon-(?:fork-proof|live-fork|recovery-live|session-proof)(?:-|$)/.test(basename(path))
  )
    return 'legacy-test';
}
