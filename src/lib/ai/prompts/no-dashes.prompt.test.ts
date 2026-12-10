import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NO_DASHES_RULE } from '../noDashes';
import { VOICE } from './turn.prompt';

/**
 * The prompts carry no em dash, so the model has none to mirror: not in a
 * rule, a schema's description, a line the code renders (the cast's "- Name
 * [id], role"), or a comment beside them. Every prompt file, tests aside.
 */
const PROMPTS = join(process.cwd(), 'src/lib/ai/prompts');

/**
 * Prompt text that lives outside the prompts folder: the texting rules every
 * story writer is given, and how a profile renders in a cast.
 */
const ELSEWHERE = [join(process.cwd(), 'src/lib/voices/texting.ts')];

function promptFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return promptFiles(path);
    return /\.ts$/.test(entry) && !/\.test\.ts$/.test(entry) ? [path] : [];
  });
}

describe('the prompt files', () => {
  const files = [...promptFiles(PROMPTS), ...ELSEWHERE];

  it('are all found', () => {
    expect(files.length).toBeGreaterThanOrEqual(20);
    expect(files.some((f) => f.endsWith('turn.prompt.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('__golden__/fingerprints.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('voices/texting.ts'))).toBe(true);
  });

  it.each(files.map((f) => [f.slice(process.cwd().length + 1), f]))(
    '%s has no em dash',
    (_name, f) => {
      const lines = readFileSync(f, 'utf8')
        .split('\n')
        .map((line, i) => `${i + 1}: ${line}`)
        .filter((line) => /[—―⸺⸻]/.test(line));
      expect(lines).toEqual([]);
    }
  );
});

describe('the rule against dashes', () => {
  it('has none itself', () => {
    expect(NO_DASHES_RULE).not.toMatch(/[–—]/);
  });

  it('is in the voice every beat writer is given', () => {
    expect(VOICE.join('\n').replace(/\n +/g, ' ')).toContain(`- ${NO_DASHES_RULE}`);
  });

  it.each([
    'ending.prompt.ts',
    'card.prompt.ts',
    'pool.prompt.ts',
    'personal.prompt.ts',
    'duet.prompt.ts',
    'recast.prompt.ts',
    'consequence.prompt.ts',
    'life-backfill.prompt.ts',
    'standings-backfill.prompt.ts',
  ])('is in the system prompt of %s', (file) => {
    const source = readFileSync(join(PROMPTS, file), 'utf8');
    const system = source.slice(source.indexOf('system: ['));
    expect(system).toContain('NO_DASHES_RULE');
  });
});
