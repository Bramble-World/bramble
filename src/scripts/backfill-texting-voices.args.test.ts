import { describe, expect, it } from 'vitest';
import { parseBackfillArgs } from './backfill-texting-voices.args';

describe("backfill-texting-voices's arguments", () => {
  it('reads --dry-run and --limit N, in either order', () => {
    expect(parseBackfillArgs([])).toEqual({ dryRun: false, limit: undefined });
    expect(parseBackfillArgs(['--dry-run'])).toEqual({ dryRun: true, limit: undefined });
    expect(parseBackfillArgs(['--limit', '50'])).toEqual({ dryRun: false, limit: 50 });
    expect(parseBackfillArgs(['--limit', '5', '--dry-run'])).toEqual({ dryRun: true, limit: 5 });
  });

  it('refuses a typo or a stray value, so it never runs unbounded by mistake', () => {
    for (const args of [
      ['--dryrun'],
      ['--limt', '5'],
      ['50'],
      ['--dry-run', 'yes'],
      ['--limit'],
      ['--limit', '0'],
      ['--limit', '-1'],
      ['--limit', '2.5'],
      ['--limit', 'ten'],
      ['--limit', '--dry-run'],
      ['--limit', '5', '--limit', '6'],
      ['--dry-run', '--dry-run'],
    ]) {
      expect(parseBackfillArgs(args)).toHaveProperty('error');
    }
  });
});
