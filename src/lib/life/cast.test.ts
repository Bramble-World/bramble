import { describe, expect, it } from 'vitest';
import {
  capMainCast,
  combineTier,
  floorTier,
  highestTier,
  MAIN_CAST_MAX,
  SUPPORTING_MOVEMENT,
  type MainCastMember,
} from './cast';

const quiet = { hasMemory: false, movement: 0, isDuetPartner: false };

describe('highestTier', () => {
  it('ranks main over supporting over extra, ignoring blanks', () => {
    expect(highestTier('extra', 'main', 'supporting')).toBe('main');
    expect(highestTier(null, 'extra', undefined)).toBe('extra');
    expect(highestTier(null, undefined)).toBeNull();
  });
});

describe('floorTier', () => {
  it('makes the other player of a story for two main', () => {
    expect(floorTier({ ...quiet, isDuetPartner: true })).toBe('main');
  });

  it('keeps anyone who remembers the player, or moved enough, at least supporting', () => {
    expect(floorTier({ ...quiet, hasMemory: true })).toBe('supporting');
    expect(floorTier({ ...quiet, movement: SUPPORTING_MOVEMENT })).toBe('supporting');
    expect(floorTier({ ...quiet, movement: SUPPORTING_MOVEMENT - 1 })).toBeNull();
  });
});

describe('combineTier', () => {
  it('takes the judgment for someone new', () => {
    expect(combineTier(null, 'extra', quiet)).toBe('extra');
  });

  it('never demotes: a main character who barely appeared stays main', () => {
    expect(combineTier('main', 'extra', quiet)).toBe('main');
  });

  it('lifts a judged extra to what their record allows', () => {
    expect(combineTier(null, 'extra', { ...quiet, hasMemory: true })).toBe('supporting');
    expect(combineTier('supporting', 'extra', { ...quiet, isDuetPartner: true })).toBe('main');
  });

  it('keeps an unjudged person where they were', () => {
    expect(combineTier('supporting', null, quiet)).toBe('supporting');
    expect(combineTier(null, null, quiet)).toBeNull();
  });
});

describe('capMainCast', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 11, n));
  const member = (personId: string, over: Partial<MainCastMember> = {}): MainCastMember => ({
    personId,
    isDuetPartner: false,
    lastAppearedAt: day(1),
    movement: 0,
    ...over,
  });

  it('keeps a main cast at the cap as it is', () => {
    const cast = Array.from({ length: MAIN_CAST_MAX }, (_, i) => member(`p${i}`));
    expect(capMainCast(cast)).toEqual([]);
  });

  it('steps the least recently seen down when a sixth joins', () => {
    const cast = [
      member('a', { lastAppearedAt: day(5) }),
      member('b', { lastAppearedAt: day(4) }),
      member('c', { lastAppearedAt: day(1) }),
      member('d', { lastAppearedAt: day(6) }),
      member('e', { lastAppearedAt: day(3) }),
      member('f', { lastAppearedAt: day(2) }),
    ];
    expect(capMainCast(cast)).toEqual(['c']);
  });

  it('breaks a tie in recency by duet partner, then movement, then id', () => {
    const cast = [
      member('partner', { isDuetPartner: true }),
      member('b', { movement: 3 }),
      member('c', { movement: 9 }),
      member('d', { movement: 9 }),
      member('e', { movement: 5 }),
      member('f', { movement: 1 }),
      member('g', { movement: 1 }),
    ];
    expect(capMainCast(cast)).toEqual(['f', 'g']);
  });

  it('lets a newer solo main in over older duet partners, so stories for two never freeze the cast', () => {
    const partners = Array.from({ length: 6 }, (_, i) =>
      member(`partner${i}`, { isDuetPartner: true, lastAppearedAt: day(i + 1) })
    );
    const solo = member('solo', { lastAppearedAt: day(10) });
    expect(capMainCast([...partners, solo]).sort()).toEqual(['partner0', 'partner1']);
  });
});
