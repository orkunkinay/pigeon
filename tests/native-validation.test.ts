import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateNativeResponse as validate } from '../src/core/requests/validation.js';
const input = 'item/tool/requestUserInput',
  command = 'item/commandExecution/requestApproval';
const question = {
  questions: [{ id: 'choice', isOther: false, options: [{ label: 'Amber' }, { label: 'Teal' }] }],
};
test('rejects malformed, cross-question and non-option answers before submission', () => {
  for (const result of [
    {},
    null,
    [],
    { answers: {} },
    { answers: { other: { answers: ['Amber'] } } },
    { answers: { choice: { answers: ['Amber', 'Teal'] } } },
    { answers: { choice: { answers: [''] } } },
    { answers: { choice: { answers: ['Run a command'] } } },
    { answers: { choice: { answers: ['Amber'], extra: true } } },
  ])
    assert.throws(() => validate(input, question, result));
  validate(input, question, { answers: { choice: { answers: ['Amber'] } } });
});
test('command schema rejects malformed, persistent, and unadvertised decisions', () => {
  const req = { availableDecisions: ['accept', 'cancel'] };
  for (const result of [
    {},
    { decision: 'decline' },
    { decision: 'acceptForSession' },
    { decision: 'accept', extra: 1 },
  ])
    assert.throws(() => validate(command, req, result));
  validate(command, req, { decision: 'cancel' });
});
