import { describe, expect, it } from 'vitest';
import { dealtLifeView, lifeDealView, lifeSheetView } from '@/lib/api/views';
import { drawLife } from './draw';
import { fakeLifeWriting } from './fake';
import { AMBITIONS, TWISTS } from './ingredients';
import { SheetUnusableError, sheetFrom, twistLeak, type LifeSheet } from './sheet';

/**
 * What the app may be sent of a dealt life (the product owner's call,
 * 2026-12-18): a hand-written tease of the twist, never the twist; the life
 * stages as numbers and ages, never their hooks. The full twist and the hooks
 * stay on the stored sheet for the writer.
 */
const SHEETS: LifeSheet[] = Array.from({ length: 600 }, (_, i) => {
  const draw = drawLife(i * 7919 + 3);
  return sheetFrom(draw, fakeLifeWriting(draw));
});

const reasonOf = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return error instanceof SheetUnusableError ? error.reason : 'other';
  }
  return 'none';
};

describe('every twist has a tease that gives nothing away', () => {
  it('is hand-written for each twist: one short lowercase line', () => {
    const teases = TWISTS.map((t) => t.tease);
    expect(new Set(teases).size).toBe(TWISTS.length);
    for (const twist of TWISTS) {
      expect(twist.tease.length).toBeGreaterThan(10);
      expect(twist.tease.length).toBeLessThanOrEqual(80);
      expect(twist.tease).toBe(twist.tease.toLowerCase());
      expect(twist.tease).toMatch(/[.?]$/);
      expect(twist.tease).not.toMatch(/[–—]/);
    }
  });

  it('never says what the twist is: none of its telling words are in its tease', () => {
    for (const twist of TWISTS) {
      expect(twist.tells.length).toBeGreaterThan(0);
      for (const tell of twist.tells) {
        expect(tell).toBe(tell.toLowerCase());
        // A tell really is in the twist it tells of, and not in the tease.
        expect({ id: twist.id, tell, inLabel: twist.label.toLowerCase().includes(tell) }).toEqual({
          id: twist.id,
          tell,
          inLabel: true,
        });
        expect({ id: twist.id, tell, inTease: twist.tease.includes(tell) }).toEqual({
          id: twist.id,
          tell,
          inTease: false,
        });
      }
    }
  });
});

describe('what the app is sent of a sheet', () => {
  it('has the tease and nothing else of the twist, and no stage hook', () => {
    for (const sheet of SHEETS) {
      const view = lifeSheetView(sheet);
      const ingredient = TWISTS.find((t) => t.id === sheet.twist.id)!;
      expect(view.twist).toEqual({ tease: ingredient.tease });
      expect(view.stages).toHaveLength(6);
      for (const stage of view.stages) {
        expect(Object.keys(stage).sort()).toEqual(['fromAge', 'stage', 'toAge']);
      }

      const sent = JSON.stringify(view).toLowerCase();
      expect(sent).not.toContain(sheet.twist.label.toLowerCase());
      expect(sent).not.toContain(sheet.twist.text.toLowerCase());
      expect(sent).not.toContain(sheet.twist.id);
      for (const { hook } of sheet.stageHooks) expect(sent).not.toContain(hook.toLowerCase());
      // Nor any of the words that would give it away, in any field at all.
      for (const tell of ingredient.tells) {
        expect({ id: ingredient.id, tell, sent: sent.includes(tell) }).toEqual({
          id: ingredient.id,
          tell,
          sent: false,
        });
      }
    }
  });

  it('is the same for the deal and for the started life', () => {
    const sheet = SHEETS[0];
    const deal = lifeDealView({ id: 'd', sheet, rerollsUsed: 0, rerollsLeft: 2 });
    const life = dealtLifeView({
      storylineId: 's',
      sessionId: 'p',
      sheet,
      age: 16,
      stage: 1,
      date: '2026-12-18',
      bars: sheet.bars,
    });
    for (const sent of [JSON.stringify(deal), JSON.stringify(life)]) {
      expect(sent).not.toContain(sheet.twist.label);
      expect(sent).not.toContain(sheet.stageHooks[0].hook);
      expect(sent).not.toContain('"hook"');
      expect(sent).not.toContain('"label":"' + sheet.twist.label);
    }
    expect(deal.sheet.twist).toEqual(lifeSheetView(sheet).twist);
  });

  it('still says how rare the life is, in all three tiers', () => {
    const tiers = new Set(SHEETS.map((sheet) => lifeSheetView(sheet).rarity));
    expect(tiers).toEqual(new Set(['common', 'rare', 'legendary']));
  });
});

describe('a writing that gives the twist away outside the twist', () => {
  const draw = drawLife(20261218);
  const writing = fakeLifeWriting(draw);
  const twist = TWISTS.find((t) => t.id === draw.twist.id)!;
  const tell = () => `and then ${twist.tells[0].toUpperCase()}, obviously`;

  it('is refused, wherever the app would have seen it', () => {
    const leak = tell();
    expect(reasonOf(() => sheetFrom(draw, writing))).toBe('none');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, premise: leak }))).toBe('twist_leak');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, title: leak }))).toBe('twist_leak');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, family: leak }))).toBe('twist_leak');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, ambition: leak }))).toBe('twist_leak');
    const cast = writing.cast.map((member, i) => (i === 0 ? { description: leak } : member));
    expect(reasonOf(() => sheetFrom(draw, { ...writing, cast }))).toBe('twist_leak');
  });

  it('is fine in the twist itself and in the hooks, which stay on the server', () => {
    const leak = tell();
    const stageHooks = writing.stageHooks.map((hook, i) => (i === 3 ? leak : hook));
    expect(reasonOf(() => sheetFrom(draw, { ...writing, twist: leak, stageHooks }))).toBe('none');
  });

  it('finds no leak in a sheet that keeps its secret', () => {
    for (const sheet of SHEETS) expect(twistLeak(sheet)).toBeNull();
  });
});

describe('twists and ambitions say nothing factual about a real place', () => {
  it('never says who founded, owns or runs the town a life is set in', () => {
    for (const item of [...TWISTS, ...AMBITIONS]) {
      expect(item.label).not.toMatch(/\b(found(ed|ing|er)s?|mayor|city hall|named after)\b/i);
    }
    const oldest = TWISTS.find((t) => t.id === 'town-founder-fraud')!;
    expect(oldest.label).toMatch(/oldest families/);
    expect(oldest.needs).toEqual({ place: ['town'], rooted: true });
  });
});
