import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
/** Fixed read-only commands; no project scripts, hooks, shell interpolation or mutation. */
export async function inspectRepository(cwd: string) {
  const git = async (args: string[]) => {
    try {
      return (
        await exec('/usr/bin/git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
          cwd,
          timeout: 3000,
          maxBuffer: 128 * 1024,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' },
        })
      ).stdout
        .trim()
        .slice(0, 4000);
    } catch {
      return null;
    }
  };
  const [head, changes] = await Promise.all([
    git(['rev-parse', 'HEAD']),
    git(['status', '--porcelain=v1', '--untracked-files=normal']),
  ]);
  return {
    head,
    changes,
    available: head !== null,
    meaning: 'Current local state only; no proof of external operation completion.',
  };
}
