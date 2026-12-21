import { describe, expect, it } from 'vitest';
import { LIFE_STAGES, LAST_STAGE, START_AGE, stageForAge } from '../stages';
import { drawLife } from './draw';
import { fakeLifeWriting } from './fake';
import { FACT_LABEL_MAX } from './types';
import {
  REROLLS_PER_DEAL,
  SHEET_LIMITS,
  SheetUnusableError,
  lifeSheetSchema,
  readLifeSheet,
  sheetFrom,
  sheetText,
  tidy,
} from './sheet';

const draw = drawLife(20261218);
const writing = fakeLifeWriting(draw);
const sheet = sheetFrom(draw, writing);

describe('the life stages', () => {
  it('are six, from 16 to old age, with no gap between them', () => {
    expect(LIFE_STAGES.map((s) => [s.fromAge, s.toAge])).toEqual([
      [16, 17],
      [18, 24],
      [25, 34],
      [35, 49],
      [50, 64],
      [65, null],
    ]);
    expect(LIFE_STAGES[0].fromAge).toBe(START_AGE);
    expect(stageForAge(16).stage).toBe(1);
    expect(stageForAge(18).stage).toBe(2);
    expect(stageForAge(49).stage).toBe(4);
    expect(stageForAge(93).stage).toBe(LAST_STAGE);
  });
});

describe('sheetFrom', () => {
  it('makes a valid sheet from any draw and its writing', () => {
    for (let seed = 0; seed < 500; seed++) {
      const dealt = drawLife(seed * 104729);
      const made = sheetFrom(dealt, fakeLifeWriting(dealt));
      expect(lifeSheetSchema.safeParse(made).success).toBe(true);
      expect(made.cast).toHaveLength(dealt.cast.length);
      expect(made.stageHooks.map((s) => s.stage)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(made.hometown.country).toBe('US');
    }
  });

  it('keeps every fact the card shows to one line, cut at a word, and the twist whole', () => {
    for (let seed = 0; seed < 300; seed++) {
      const dealt = drawLife(seed * 7919);
      const made = sheetFrom(dealt, fakeLifeWriting(dealt));
      for (const part of ['family', 'money', 'gift', 'ambition'] as const) {
        expect(made[part].label.length).toBeLessThanOrEqual(FACT_LABEL_MAX);
        // Written to fit: nothing is cut in practice.
        expect(made[part].label).toBe(dealt[part].label);
      }
      expect(made.twist.label).toBe(dealt.twist.label);
    }
    // An ingredient that didn't fit is cut at a word on the way in, never mid-word.
    const long =
      'a family with a very long story about who they are and where they came from and why';
    const cut = sheetFrom({ ...draw, family: { ...draw.family, label: long } }, writing).family
      .label;
    expect(cut.length).toBeLessThanOrEqual(FACT_LABEL_MAX);
    expect(long.startsWith(cut)).toBe(true);
    expect(long[cut.length]).toBe(' ');
    // The twist is the writers' alone, and is never cut.
    const twist = `${draw.twist.label} ${'and more '.repeat(20)}`.trim();
    expect(
      sheetFrom({ ...draw, twist: { ...draw.twist, label: twist } }, writing).twist.label
    ).toBe(twist);
  });

  it('takes every fact from the draw, and only the wording from the writing', () => {
    expect(sheet.name).toBe(draw.name);
    expect(sheet.gender).toBe(draw.gender);
    expect(sheet.pronouns).toBe(draw.pronouns);
    expect(sheet.rarity).toBe(draw.rarity);
    expect(sheet.hometown).toMatchObject({ city: draw.where.city, state: draw.where.state });
    expect(sheet.bars).toEqual(draw.bars);
    expect(sheet.twist).toMatchObject({ id: draw.twist.id, label: draw.twist.label });
    expect(sheet.cast.map((m) => [m.name, m.pronouns, m.relationship])).toEqual(
      draw.cast.map((m) => [m.name, m.pronouns, m.relationship])
    );
    expect(sheet.twist.text).toBe(writing.twist);
  });

  it('refuses a writing that does not cover the draw', () => {
    const reason = (change: Partial<typeof writing>) => {
      try {
        sheetFrom(draw, { ...writing, ...change });
      } catch (error) {
        return error instanceof SheetUnusableError ? error.reason : 'other';
      }
      return 'none';
    };
    expect(reason({ cast: writing.cast.slice(1) })).toBe('cast_count');
    expect(reason({ stageHooks: writing.stageHooks.slice(0, 5) })).toBe('hook_count');
    expect(reason({ premise: '   ' })).toBe('empty');
    expect(reason({})).toBe('none');
  });

  it('cuts writing that runs long at a word, and lowercases the title', () => {
    const long = 'word '.repeat(400);
    const made = sheetFrom(draw, { ...writing, premise: long, title: "The Pastor's Kid" });
    expect(made.premise.length).toBeLessThanOrEqual(SHEET_LIMITS.premise);
    expect(made.premise.endsWith('word')).toBe(true);
    expect(made.title).toBe("the pastor's kid");
    expect(tidy('  two   spaces\nand a line  ', 100)).toBe('two spaces and a line');
  });
});

describe('the sheet schema', () => {
  it('holds the shape: four to six people, six hooks, bars 0 to 100, the United States', () => {
    const ok = (change: object) => lifeSheetSchema.safeParse({ ...sheet, ...change }).success;
    expect(ok({})).toBe(true);
    expect(ok({ cast: sheet.cast.slice(0, 3) })).toBe(false);
    expect(ok({ cast: [...sheet.cast, ...sheet.cast].slice(0, 7) })).toBe(false);
    expect(ok({ stageHooks: sheet.stageHooks.slice(0, 5) })).toBe(false);
    expect(ok({ bars: { ...sheet.bars, money: 101 } })).toBe(false);
    expect(ok({ bars: { ...sheet.bars, health: -1 } })).toBe(false);
    expect(ok({ bars: { happiness: 50, health: 50, money: 50 } })).toBe(false);
    expect(ok({ hometown: { ...sheet.hometown, country: 'CA' } })).toBe(false);
    expect(ok({ rarity: 'mythic' })).toBe(false);
    expect(ok({ version: 2 })).toBe(false);
  });

  it('reads a stored sheet, and reads one it cannot understand as null', () => {
    expect(readLifeSheet(JSON.parse(JSON.stringify(sheet)))).toEqual(sheet);
    expect(readLifeSheet({ version: 9 })).toBeNull();
    expect(readLifeSheet(null)).toBeNull();
  });

  it('gives the safety check every written word, and none of the ids', () => {
    const text = sheetText(sheet);
    expect(text).toContain(sheet.premise);
    expect(text).toContain(sheet.cast[0].description);
    expect(text).toContain(sheet.stageHooks[5].hook);
    expect(text).not.toContain(sheet.twist.id);
  });

  it('allows two re-rolls per deal', () => {
    expect(REROLLS_PER_DEAL).toBe(2);
  });
});
