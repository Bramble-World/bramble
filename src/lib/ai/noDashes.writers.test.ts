import { describe, expect, it } from 'vitest';
import { MockLanguageModelV3, convertArrayToReadableStream } from 'ai/test';
import { z } from 'zod';
import { createFakeGenerator } from './generator.fake';
import { createGenerator } from './generator.openai';
import { keepsDashes } from './noDashes';
import type { PromptSpec } from './prompt';
import { allTurnParts, turnPromptFor } from './prompts/turn.prompt';

/**
 * Every writer's output is cleaned where it is parsed: whatever the model
 * writes, no em dash reaches anything that reads it, in any field the reader
 * could see. Each writer is given an answer with a dash in every string its
 * schema has, built from the schema itself, so a field added later is covered
 * without anyone remembering to add it here.
 */
const modules = import.meta.glob('./prompts/*.prompt.ts', { eager: true });

function isSpec(value: unknown): value is PromptSpec<unknown, unknown> {
  const spec = value as Partial<PromptSpec<unknown, unknown>> | null;
  return (
    typeof spec === 'object' &&
    spec !== null &&
    typeof spec.name === 'string' &&
    typeof spec.stage === 'string' &&
    typeof spec.render === 'function' &&
    spec.schema instanceof z.ZodType
  );
}

const writers = new Map<string, PromptSpec<unknown, unknown>>();
for (const exported of Object.values(modules)) {
  for (const value of Object.values(exported as Record<string, unknown>)) {
    if (isSpec(value)) writers.set(`${value.name}#${schemaKey(value)}`, value);
  }
}
for (const parts of allTurnParts()) {
  const writer = turnPromptFor(parts) as PromptSpec<unknown, unknown>;
  writers.set(`${writer.name}#${schemaKey(writer)}`, writer);
}

/** Writers that share a name differ in their schema (the turn's parts). */
function schemaKey(spec: PromptSpec<unknown, unknown>): string {
  return JSON.stringify(z.toJSONSchema(spec.schema, { io: 'input' }));
}

const DASHED = 'wait — no';

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
};

/** An answer the schema accepts, with `DASHED` in every string. */
function sample(schema: JsonSchema): unknown {
  if (schema.anyOf) {
    const branch = schema.anyOf.find((b) => b.type !== 'null') ?? schema.anyOf[0];
    return sample(branch);
  }
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  switch (type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, field]) => [key, sample(field)])
      );
    case 'array': {
      const count = Math.min(Math.max(schema.minItems ?? 1, 1), schema.maxItems ?? 1);
      return Array.from({ length: count }, () => sample(schema.items ?? {}));
    }
    case 'string':
      return DASHED;
    case 'integer':
    case 'number':
      return schema.minimum ?? (schema.maximum !== undefined ? Math.min(1, schema.maximum) : 1);
    case 'boolean':
      return false;
    case 'null':
      return null;
    default:
      return DASHED;
  }
}

/** Every string in `value` with the key it is under. */
function strings(value: unknown, key: string | null = null): Array<[string | null, string]> {
  if (typeof value === 'string') return [[key, value]];
  if (Array.isArray(value)) return value.flatMap((item) => strings(item, key));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => strings(v, k));
  }
  return [];
}

function expectClean(value: unknown) {
  const all = strings(value);
  expect(all.length).toBeGreaterThan(0);
  for (const [key, text] of all) {
    if (key !== null && keepsDashes(key)) continue;
    expect({ key, text }).toEqual({ key, text: expect.not.stringMatching(/[–—]/) });
  }
}

const answers = [...writers.values()].map((spec) => {
  const answer = sample(z.toJSONSchema(spec.schema, { io: 'input' }) as JsonSchema);
  return { name: spec.name, spec, answer };
});

describe('every writer', () => {
  it('is found: each prompt file and every turn writer', () => {
    const names = new Set(answers.map((a) => a.name));
    for (const name of [
      'turn.generate',
      'turn.episode',
      'consequence.commit',
      'consequence.life',
      'ending.summarise',
      'ending.summarise.life',
      'story.card',
      'story.recast',
      'pool.rewrite',
      'personal.rewrite',
      'duet.write',
      'life.backfill',
      'standings.backfill',
      'chatgpt.situations',
      'arc.summarise',
      'extraction.storyline',
    ]) {
      expect(names).toContain(name);
    }
    expect(answers.length).toBeGreaterThanOrEqual(30);
  });

  it.each(answers)('$name: the sample answer satisfies its schema', ({ spec, answer }) => {
    expect(spec.schema.safeParse(answer).success).toBe(true);
  });

  it.each(answers)('$name: the fake generator cleans it, run and streamed', async (writer) => {
    const fake = createFakeGenerator();
    fake.register(writer.spec, () => writer.answer);
    const vars = {} as never;
    // The fake renders the prompt, which these empty vars can't: stand in for it.
    const spec = { ...writer.spec, render: () => ({ system: '', prompt: '' }) };

    expectClean((await fake.run(spec, vars)).value);
    const partials: unknown[] = [];
    const streamed = await fake.stream(spec, vars, { onPartial: (p) => partials.push(p) });
    expectClean(streamed.value);
    for (const partial of partials) {
      for (const [key, text] of strings(partial)) {
        if (key !== null && keepsDashes(key)) continue;
        expect(text).not.toMatch(/—/);
      }
    }
  });

  it.each(answers)('$name: the OpenAI generator cleans it, run and streamed', async (writer) => {
    const text = JSON.stringify(writer.answer);
    const spec = { ...writer.spec, render: () => ({ system: 'SYSTEM', prompt: 'PROMPT' }) };
    const model = new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [{ type: 'text' as const, text }],
        finishReason: { unified: 'stop' as const, raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      }),
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: 'stream-start' as const, warnings: [] },
          { type: 'text-start' as const, id: '1' },
          // In small pieces, so partials end mid-word and mid-dash.
          ...(text.match(/[\s\S]{1,7}/g) ?? []).map((delta) => ({
            type: 'text-delta' as const,
            id: '1',
            delta,
          })),
          { type: 'text-end' as const, id: '1' },
          {
            type: 'finish' as const,
            finishReason: { unified: 'stop' as const, raw: 'stop' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          },
        ]) as never,
      }),
    });
    const generator = createGenerator(() => model);
    const vars = {} as never;

    expectClean((await generator.run(spec, vars)).value);
    const partials: unknown[] = [];
    const streamed = await generator.stream(spec, vars, { onPartial: (p) => partials.push(p) });
    expectClean(streamed.value);
    expect(partials.length).toBeGreaterThan(1);
    for (const partial of partials) {
      for (const [key, value] of strings(partial)) {
        if (key !== null && keepsDashes(key)) continue;
        expect(value).not.toMatch(/—/);
      }
    }
  });
});
