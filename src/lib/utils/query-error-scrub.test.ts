import { describe, expect, it, vi } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm';
import { handleError } from './api.handler-errors';
import { describeQueryError, isQueryError, scrubQueryErrorEvent } from './query-error-scrub';

vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));

const SENTINEL = 'wombatsentinel';

/** A failed insert as drizzle throws it, the words in its params and its cause's detail. */
function failedInsert() {
  const cause = Object.assign(new Error('new row violates check constraint'), {
    code: '23514',
    detail: `Failing row contains (${SENTINEL}).`,
  });
  return new DrizzleQueryError(
    'insert into "turn_choices" ("reply") values ($1)',
    [SENTINEL],
    cause
  );
}

describe('a failed query, scrubbed', () => {
  it('is recognised, itself or as a cause', () => {
    expect(isQueryError(failedInsert())).toBe(true);
    expect(isQueryError(new Error('wrapped', { cause: failedInsert() }))).toBe(true);
    expect(isQueryError(new Error('plain'))).toBe(false);
  });

  it('is described for a log without its values', () => {
    const described = describeQueryError(failedInsert());
    expect(JSON.stringify(described)).not.toContain(SENTINEL);
    expect(described).toMatchObject({ name: 'DrizzleQueryError', code: '23514' });
    expect(described.message).toContain('insert into "turn_choices"');
  });

  it('is reported to Sentry without its values (beforeSend)', () => {
    const error = failedInsert();
    const event = scrubQueryErrorEvent({
      message: error.message,
      exception: { values: [{ value: error.message }, { value: `Key (reply)=(${SENTINEL}) x` }] },
      extra: { error: { params: [SENTINEL] } },
    });
    expect(JSON.stringify(event)).not.toContain(SENTINEL);
    expect(event.exception?.values?.[0].value).toContain('params: [scrubbed]');
  });

  it('never reaches console.error through handleError', async () => {
    const logged: unknown[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => logged.push(...args));
    const response = handleError(failedInsert());
    spy.mockRestore();
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain(SENTINEL);
    expect(JSON.stringify(logged)).not.toContain(SENTINEL);
    expect(logged.map(String).join(' ')).not.toContain(SENTINEL);
  });
});
