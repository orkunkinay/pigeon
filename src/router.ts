import { normalized, statusReply } from './conversation/status.js';
import { Voice } from './conversation/voice.js';
import type { Session } from './runtimes/codex/adapter.js';
export type Intent =
  | 'status'
  | 'sessions'
  | 'interrupt'
  | 'watch'
  | 'instruction'
  | 'ambiguous'
  | 'discuss'
  | 'resume'
  | 'goal_resume'
  | 'goal_pause';
export type RouteCategory =
  'DISCUSS' | 'STATUS' | 'INSTRUCT' | 'INTERRUPT' | 'RESUME' | 'APPROVAL_RESPONSE' | 'CLARIFY';
export function goalControl(text: string): 'goal_resume' | 'goal_pause' | undefined {
  const t = normalized(text).replace(/^pigeon[, ]+/, '');
  const slash =
    /^(?:(?:please|just)\s+)?(?:(?:type|run|execute|send)\s+)?(?:the command\s+)?[`"']?\/goal\s+(resume|pause)[`"']?(?:\s+(?:please|now))?(?:\s+and let it do (?:its|it's) thing)?$/.exec(
      t,
    );
  if (slash) return slash[1] === 'resume' ? 'goal_resume' : 'goal_pause';
  const natural =
    /^(?:(?:please|just)\s+)?(?:(?:can|could|would|will) you\s+)?(resume|unpause|pause)\s+(?:(?:the|my|this)\s+)?(?:(?:native|programme|program|current|paused)\s+)*goal(?:\s+(?:please|now|again))?$/.exec(
      t,
    );
  return natural ? (natural[1] === 'pause' ? 'goal_pause' : 'goal_resume') : undefined;
}
export function affirmative(text: string) {
  return /^(?:yes|yep|yeah|ok(?:ay)?|sure|go ahead|do it|let's do it|lets do it)(?:[, ]+(?:please|go ahead|do it|let's do it|lets do it|send it))?[.!]?$/i.test(
    text.trim(),
  );
}
export function classify(text: string): Intent {
  const t = normalized(text).replace(/^pigeon[, ]+/, '');
  const native = goalControl(text);
  if (native) return native;
  if (/^(hey|hi|hello|hola|merhaba)$/.test(t)) return 'status';
  if (
    /^(sessions|projects|list sessions|show sessions|help|what unfinished sessions do i have|what sessions do i have|what sessions are stopped|which ones are stopped|what's still unfinished|what's unfinished|which projects are unfinished)$/.test(
      t,
    )
  )
    return 'sessions';
  if (
    /^(stop|pause|interrupt|cancel)(?:\s+(?:working|the|current|task|tests?|work|execution|running|on|.*session).*)?$/.test(
      t,
    )
  )
    return 'interrupt';
  if (
    /^(?:(?:please|okay|ok)[, ]+)*(?:(?:can|could|would|will) you\s+)?(?:continue|resume|restart|pick up where we left off)(?:\s|[.!,:;]|$)/.test(
      t,
    )
  )
    return 'resume';
  if (
    /^(status|any updates|are you stuck|what are you doing|how.s it going|hey,? (what are you doing|how.s it going)|how are the tests going|what's failing|what is failing|what failed|which tests are failing|how is it going|how's it going|how are things|any news|what's happening|cómo va|como va|qué está fallando|nasıl gidiyor|durum ne)$/.test(
      t,
    )
  )
    return 'status';
  if (/^(let me know|send me an update|notify me).*(finished|complete|done)$/.test(t))
    return 'watch';
  if (affirmative(text) || /^(done|no|approve|deny)$/.test(t)) return 'ambiguous';
  if (/^(?:don't|do not|never) (?:run|use|spend|change|modify|commit|push|stop|delete)\b/.test(t))
    return 'instruction';
  if (
    /^(?:(?:please|okay|ok|yes)[, ]+)*(?:(?:can|could|would) you\s+)?(?:tell codex to|focus on|prioriti[sz]e|commit|run|execute|implement|fix|change|add|remove|delete|benchmark|test|build|deploy|push|use|switch to|try|work on)\b/.test(
      t,
    )
  )
    return 'instruction';
  if (
    /^(?:okay|ok|yes|let's|lets|go ahead|do it)[, ]*(?:let's do it|lets do it|do it|go ahead)?$/.test(
      t,
    )
  )
    return 'ambiguous';
  return 'discuss';
}
export function category(intent: Intent, correlatedResponse = false): RouteCategory {
  if (correlatedResponse) return 'APPROVAL_RESPONSE';
  return (
    {
      discuss: 'DISCUSS',
      status: 'STATUS',
      instruction: 'INSTRUCT',
      interrupt: 'INTERRUPT',
      resume: 'RESUME',
      goal_resume: 'RESUME',
      goal_pause: 'INTERRUPT',
      ambiguous: 'CLARIFY',
      sessions: 'CLARIFY',
      watch: 'INSTRUCT',
    } as const
  )[intent];
}
export function selectSession(
  sessions: Session[],
  bound?: string,
  explicit?: string,
): Session | undefined {
  if (bound) return sessions.find((s) => s.id === bound); // a stale binding must never fall through
  if (explicit) {
    const matches = sessions.filter(
      (s) =>
        s.project.toLowerCase() === explicit.toLowerCase() ||
        s.name.toLowerCase() === explicit.toLowerCase(),
    );
    return matches.length === 1 ? matches[0] : undefined;
  }
  return sessions.length === 1 ? sessions[0] : undefined;
}
export function statusText(session: Session, thread: any, voice = new Voice()): string {
  return statusReply(session, thread, 'status', voice)!;
}

/** A terse reply needs an actual conversational request in the mapped session. */
export function awaitsConversationalReply(thread: any): boolean {
  const message = thread.turns
    ?.at(-1)
    ?.items?.findLast((i: any) => i.type === 'agentMessage' && i.text)?.text;
  return (
    typeof message === 'string' &&
    /\?|please (?:reply|confirm|choose|select|tell me)|waiting for your (?:answer|response)|let me know (?:when|once)|when you.?re done/i.test(
      message,
    )
  );
}
