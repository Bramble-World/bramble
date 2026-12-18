import { describe, expect, it } from 'vitest';
import {
  ADULT_NAMES,
  AMBITIONS,
  ELDER_NAMES,
  FAMILY,
  GIFTS,
  MONEY,
  PEER_NAMES,
  TWISTS,
  WHERE,
} from './ingredients';
import { twistFits } from './draw';
import { BARS, RARITIES, type Ingredient } from './types';

/** The fifty states and the District of Columbia: a life is set in the United States only. */
const US_STATES = new Set(
  (
    'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ ' +
    'NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'
  ).split(' ')
);

const LISTS: Record<string, readonly Ingredient[]> = {
  where: WHERE,
  family: FAMILY,
  money: MONEY,
  gift: GIFTS,
  twist: TWISTS,
  ambition: AMBITIONS,
};

const words = (item: Ingredient): string =>
  Object.values(item)
    .filter((value): value is string => typeof value === 'string')
    .join(' ');

/**
 * What no ingredient may be about: the character is 16 at the start, so
 * nothing sexual; never self-harm or an eating disorder (the content rules in
 * `types.ts`). A blunt word list, on purpose: it is the lists being hand-written
 * with care that keeps them safe, and this fails loudly if one slips.
 */
const BANNED =
  /\b(sex|sexy|sexual|sexting|nude|nudes|naked|porn|hook ?up|hooked up|virgin|virginity|pregnan\w*|abortion|std|seduc\w*|lingerie|onlyfans|suicid\w*|self.?harm|cutting|overdose|anorexi\w*|bulimi\w*|purg\w*|starv\w*|eating disorder|rape\w*|molest\w*|groom\w*)\b/i;

describe('the ingredient lists', () => {
  it('have a real first set: at least a dozen each of where, family, twist and ambition', () => {
    for (const kind of ['where', 'family', 'twist', 'ambition']) {
      expect(LISTS[kind].length).toBeGreaterThanOrEqual(12);
    }
    expect(MONEY.length).toBeGreaterThanOrEqual(6);
    expect(GIFTS.length).toBeGreaterThanOrEqual(10);
  });

  it('give every ingredient its own id, across all the lists', () => {
    const ids = Object.values(LISTS).flatMap((list) => list.map((item) => item.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("have something to deal in every tier of every list that sets a life's rarity", () => {
    for (const kind of ['where', 'family', 'money', 'gift', 'twist']) {
      for (const rarity of RARITIES) {
        // Two at least, so a re-roll always has another to deal.
        expect(LISTS[kind].filter((item) => item.rarity === rarity).length).toBeGreaterThan(1);
      }
    }
    // Most of each list is common: a rare life is rare.
    for (const list of Object.values(LISTS)) {
      const common = list.filter((item) => item.rarity === 'common').length;
      expect(common).toBeGreaterThan(list.length / 2);
    }
    expect(AMBITIONS.every((a) => a.rarity === 'common')).toBe(true);
  });

  it('set every hometown in the United States', () => {
    for (const place of WHERE) {
      expect(US_STATES.has(place.state)).toBe(true);
      expect(place.city.length).toBeGreaterThan(1);
      expect(place.kind.length).toBeGreaterThan(10);
    }
  });

  it('give every family one to three people at home, so a cast is four to six', () => {
    for (const family of FAMILY) {
      expect(family.cast.length).toBeGreaterThanOrEqual(1);
      expect(family.cast.length).toBeLessThanOrEqual(3);
      const relationships = family.cast.map((m) => m.relationship);
      expect(new Set(relationships).size).toBe(relationships.length);
    }
  });

  it('have a family for every twist that is about someone, and plenty that fit any family', () => {
    for (const twist of TWISTS) {
      expect(FAMILY.some((family) => twistFits(twist, family))).toBe(true);
    }
    // Every family can be dealt a twist in every tier.
    for (const family of FAMILY) {
      for (const rarity of RARITIES) {
        expect(TWISTS.some((t) => t.rarity === rarity && twistFits(t, family))).toBe(true);
      }
    }
  });

  it('move the starting bars by whole, modest amounts, on the four bars only', () => {
    for (const list of Object.values(LISTS)) {
      for (const item of list) {
        for (const [bar, step] of Object.entries(item.bars ?? {})) {
          expect(BARS).toContain(bar);
          expect(Number.isInteger(step)).toBe(true);
          expect(Math.abs(step)).toBeLessThanOrEqual(45);
        }
      }
    }
  });

  it('hold the content rules: nothing sexual, no self-harm, no eating disorders', () => {
    for (const [kind, list] of Object.entries(LISTS)) {
      for (const item of list) {
        expect({ kind, id: item.id, banned: BANNED.test(words(item)) }).toEqual({
          kind,
          id: item.id,
          banned: false,
        });
      }
    }
  });

  it('use no dashes, which the writer is told never to use', () => {
    for (const list of Object.values(LISTS)) {
      for (const item of list) expect(words(item)).not.toMatch(/[–—]/);
    }
  });

  it('have enough names that a cast never runs out, and none twice in a list', () => {
    for (const names of [PEER_NAMES, ADULT_NAMES, ELDER_NAMES]) {
      for (const list of Object.values(names)) {
        expect(new Set(list).size).toBe(list.length);
        expect(list.length).toBeGreaterThanOrEqual(3);
      }
    }
    expect(PEER_NAMES.female.length).toBeGreaterThanOrEqual(30);
    expect(PEER_NAMES.male.length).toBeGreaterThanOrEqual(30);
  });
});
