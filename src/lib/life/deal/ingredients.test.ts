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
import { dealtCast } from '../cast-kind';
import { dealtStanding } from './dealt-age';
import { fits } from './draw';
import { BARS, FACT_LABEL_MAX, PLACE_SIZES, RARITIES, type Ingredient } from './types';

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

  it('give every family one or two people in the cast, so a cast is four to six', () => {
    for (const family of FAMILY) {
      expect(family.cast.length).toBeGreaterThanOrEqual(1);
      expect(family.cast.length).toBeLessThanOrEqual(2);
      const relationships = family.cast.map((m) => m.relationship);
      expect(new Set(relationships).size).toBe(relationships.length);
    }
  });

  it('have a twist and an ambition for every place and family, in every tier', () => {
    for (const where of WHERE) {
      for (const family of FAMILY) {
        for (const rarity of RARITIES) {
          const dealable = TWISTS.filter(
            (t) => t.rarity === rarity && fits(t.needs, where, family)
          );
          // Two at least, so a re-roll has another to deal.
          expect(dealable.length).toBeGreaterThan(1);
        }
        expect(AMBITIONS.filter((a) => fits(a.needs, where, family)).length).toBeGreaterThan(10);
      }
    }
    // And every twist and ambition can be dealt somewhere.
    for (const item of [...TWISTS, ...AMBITIONS]) {
      expect(WHERE.some((w) => FAMILY.some((f) => fits(item.needs, w, f)))).toBe(true);
    }
  });

  it('name only people a family has, and families that exist, in what a twist needs', () => {
    const relationships = new Set(FAMILY.flatMap((f) => f.cast.map((m) => m.relationship)));
    const families = new Set(FAMILY.map((f) => f.id));
    for (const item of [...TWISTS, ...AMBITIONS]) {
      if (item.needs?.person) expect(relationships.has(item.needs.person)).toBe(true);
      for (const id of item.needs?.notFamily ?? []) expect(families.has(id)).toBe(true);
    }
  });

  it('say "this town" only where a town is needed, and never in a family or a gift', () => {
    for (const item of [...TWISTS, ...AMBITIONS]) {
      if (/\btown\b/.test(item.label)) expect(item.needs?.place).toEqual(['town']);
    }
    for (const item of [...FAMILY, ...MONEY, ...GIFTS]) expect(item.label).not.toMatch(/\btown\b/);
  });

  /**
   * A real place is a setting: its description is neutral or fond. A blunt
   * list of the ways the first set ran places down (empty, dying, somewhere to
   * leave, who is rich there), so one doesn't come back; reading each `kind`
   * with that eye is still the rule.
   */
  it('never describe a real place unflatteringly, or by who is rich or poor there', () => {
    const UNKIND =
      /\b(empty|dying|dead|nobody|no one|nowhere|leav\w*|left behind|stuck|escape\w*|boring|beige|strip malls?|poor|broke|rich|wealthy|billionaires?|gated|rough|dangerous|crime|ugly|gossip|secrets?|forgotten|has-been|rust\w*|decay\w*|odd|weird)\b/i;
    for (const place of WHERE) {
      expect({ id: place.id, unkind: UNKIND.test(place.kind) }).toEqual({
        id: place.id,
        unkind: false,
      });
      expect(PLACE_SIZES).toContain(place.size);
      // Where you are from doesn't decide your money: the money background does.
      expect(place.bars?.money).toBeUndefined();
    }
  });

  it('describe no adult at home by how close in age they are to the character', () => {
    for (const family of FAMILY) {
      expect(family.label).not.toMatch(/older than you|younger than|barely|your age who is/i);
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

  it('call a town a town and a city a city: the size and the description agree', () => {
    for (const place of WHERE) {
      const says = (word: string) => new RegExp(`\\b${word}\\b`, 'i').test(place.kind);
      if (place.size === 'town') expect([place.id, says('city')]).toEqual([place.id, false]);
      if (place.size === 'city') {
        expect([place.id, says('town') || says('suburb')]).toEqual([place.id, false]);
      }
      if (place.size === 'suburb') expect([place.id, says('suburb')]).toEqual([place.id, true]);
    }
  });

  it('give every family money it could have, in every tier it can be dealt with', () => {
    const levels = new Set(MONEY.map((m) => m.level));
    expect(levels).toEqual(new Set(['poor', 'modest', 'comfortable', 'rich', 'fallen']));
    for (const family of FAMILY) {
      for (const level of family.money ?? []) expect(levels.has(level)).toBe(true);
      // A life has one legendary and one rare ingredient at most, so a rare
      // family is never dealt rare money, nor a legendary one legendary money.
      for (const rarity of RARITIES.filter((r) => r === 'common' || r !== family.rarity)) {
        const allowed = MONEY.filter(
          (m) => m.rarity === rarity && (!family.money || family.money.includes(m.level))
        );
        expect({ family: family.id, rarity, any: allowed.length > 0 }).toEqual({
          family: family.id,
          rarity,
          any: true,
        });
      }
    }
  });

  it('word the one romantic ambition as a hope for someday, not something happening at 16', () => {
    const love = AMBITIONS.find((a) => a.id === 'one-great-love')!;
    expect(love.label).toMatch(/^someday\b/);
    for (const ambition of AMBITIONS) {
      expect(ambition.label).not.toMatch(/\b(crush|boyfriend|girlfriend|dating|in love with)\b/i);
    }
  });
});

describe('what a life’s card shows of each fact', () => {
  const facts = [
    ...FAMILY.map((item) => ['family', item] as const),
    ...MONEY.map((item) => ['money', item] as const),
    ...GIFTS.map((item) => ['gift', item] as const),
    ...AMBITIONS.map((item) => ['ambition', item] as const),
  ];

  it('is one line a fact: no label of a family, money, gift or ambition is over 60 characters', () => {
    expect(FACT_LABEL_MAX).toBe(60);
    const over = facts
      .filter(([, item]) => item.label.length > FACT_LABEL_MAX)
      .map(([part, item]) => `${part}/${item.id}: ${item.label.length}`);
    expect(over).toEqual([]);
    // And none is so short it says nothing, or ends mid-thought on punctuation.
    for (const [, item] of facts) {
      expect(item.label.length).toBeGreaterThan(10);
      expect(item.label).not.toMatch(/[,:;\s]$/);
    }
  });

  it('keeps the full set-up for the writer beside a label that leaves something out', () => {
    const detailed = facts.filter(([, item]) => item.detail !== undefined);
    expect(detailed.length).toBeGreaterThan(0);
    for (const [, item] of detailed) {
      expect(item.detail!.length).toBeGreaterThan(item.label.length);
      // The writer's words keep the rules the card's do: they are told to the model.
      expect(item.detail).not.toMatch(/\btown\b/);
      expect(item.detail).not.toMatch(/older than you|younger than|barely|your age who is/i);
    }
  });

  it('says what the set-up says: a short label never turns one family into another', () => {
    const family = (id: string) => FAMILY.find((item) => item.id === id)!;
    // Her mom is there: the sister half raised her, she did not raise her.
    expect(family('single-mom-two-jobs').label).toMatch(/half raised/);
    expect(family('single-mom-two-jobs').label).toMatch(/mom/);
    // The cousin whose room it is: the set-up's own detail, so the card says so.
    expect(family('aunt-and-uncle').label).toMatch(/cousin/);
    // The win was two years ago: it is new.
    expect(MONEY.find((item) => /new money/.test(item.label))!.label).toMatch(/two years ago/);
  });

  it('gives a sister who got custody at nineteen an age that fits: she is no teenager now', () => {
    const sister = FAMILY.find((item) => item.id === 'raised-by-sister')!;
    expect(sister.label).toMatch(/nineteen/);
    const dealt = dealtStanding(sister.id, 'older sister');
    expect(dealt.kind).toBe('family');
    // At 16 she is well past the nineteen she was when she took you in.
    expect(16 - dealt.bornAtAge!).toBeGreaterThanOrEqual(25);
    // Any other older sister is a few years older, as before.
    expect(dealtStanding('single-mom-two-jobs', 'older sister')).toEqual(dealtCast('older sister'));
    expect(dealtStanding('no-such-family', 'mom')).toEqual(dealtCast('mom'));
    expect(dealtStanding(sister.id, 'best friend')).toEqual(dealtCast('best friend'));
  });
});
