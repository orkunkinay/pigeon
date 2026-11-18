/** Strict responses for the two native request families Pigeon can answer remotely.
 * Validation happens before touching a request's local state or sending a frame.
 */
const object = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: Record<string, any>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
export function validateNativeResponse(method: string, request: any, result: unknown): void {
  if (!request || !object(result)) throw Error('Invalid native response');
  if (method === 'item/commandExecution/requestApproval') {
    if (!exact(result, ['decision']) || !['accept', 'decline', 'cancel'].includes(result.decision))
      throw Error('Only an explicit one-time native decision is supported');
    if (
      request.availableDecisions &&
      (!Array.isArray(request.availableDecisions) ||
        !request.availableDecisions.includes(result.decision))
    )
      throw Error('This decision is not offered by the original request');
    return;
  }
  if (method !== 'item/tool/requestUserInput') throw Error('Unsupported native response schema');
  const questions = request.questions;
  if (!Array.isArray(questions) || questions.length !== 1 || questions[0]?.isSecret)
    throw Error('Answer this question locally');
  const q = questions[0];
  if (
    typeof q.id !== 'string' ||
    !q.id ||
    !exact(result, ['answers']) ||
    !object(result.answers) ||
    !exact(result.answers, [q.id])
  )
    throw Error('Response does not match the original question IDs');
  const value = result.answers[q.id];
  if (
    !object(value) ||
    !exact(value, ['answers']) ||
    !Array.isArray(value.answers) ||
    value.answers.length !== 1 ||
    typeof value.answers[0] !== 'string' ||
    !value.answers[0].trim() ||
    value.answers[0].length > 3000
  )
    throw Error('A single nonempty answer of at most 3000 characters is required');
  if (q.isOther === false && !q.options?.some((o: any) => o.label === value.answers[0]))
    throw Error('Choose an option from the original question');
}
