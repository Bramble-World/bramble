import { describe, expect, it } from 'vitest';
import {
  conflictBetween,
  findDuplicates,
  findReusable,
  mergedFacts,
  mergedRelationshipType,
  mergedTier,
  newestRelationshipType,
  normalizeName,
  pickSurvivor,
  pronounsCompatible,
  relationshipCategory,
  relationshipKey,
  relationshipsCompatible,
  type PersonRecord,
} from './duplicates';
import { MAX_FACTS_PER_PERSON } from './standing';

const day = (n: number) => new Date(Date.UTC(2026, 11, n));

let next = 0;
function person(overrides: Partial<PersonRecord> = {}): PersonRecord {
  next += 1;
  return {
    personId: `p${String(next).padStart(3, '0')}`,
    name: 'Ivo',
    pronouns: 'he',
    relationshipType: 'your ex',
    sourceContactRef: null,
    storylineIds: [`s${next}`],
    fromChatGPT: false,
    lastChangeAt: null,
    storyActiveAt: null,
    createdAt: day(1),
    ...overrides,
  };
}

describe('normalizeName', () => {
  it('ignores case and every kind of spacing', () => {
    expect(normalizeName('Ivo')).toBe('ivo');
    expect(normalizeName('  IVO ')).toBe('ivo');
    expect(normalizeName('Mary  Ann')).toBe(normalizeName('maryann'));
    expect(normalizeName('Mary\tAnn')).toBe(normalizeName('Mary Ann'));
  });

  it('keeps different names apart', () => {
    expect(normalizeName('Ivo')).not.toBe(normalizeName('Iva'));
    expect(normalizeName('Maya')).not.toBe(normalizeName('Maya Chen'));
  });

  it('reads composed and decomposed accents as one', () => {
    expect(normalizeName('Zoé')).toBe(normalizeName('Zoé'));
  });
});

describe('relationshipKey', () => {
  it('reads the kind of relationship from the phrase', () => {
    expect(relationshipKey('your older sister')).toBe('sibling');
    expect(relationshipKey('sibling')).toBe('sibling');
    expect(relationshipKey('ex')).toBe('ex');
    expect(relationshipKey('your ex-boyfriend')).toBe('ex');
    expect(relationshipKey('old_friend')).toBe('old_friend');
    expect(relationshipKey('your best friend since fourth grade')).toBe('best_friend');
  });

  it('reads a phrase with no known kind from its head', () => {
    expect(relationshipKey('your coworker')).toBe('coworker');
    expect(relationshipKey('your coworker at the café')).toBe('coworker');
    expect(relationshipKey('Coworker')).toBe('coworker');
  });

  it('is null for no relationship, or a neutral one', () => {
    expect(relationshipKey(null)).toBeNull();
    expect(relationshipKey('')).toBeNull();
    expect(relationshipKey('someone')).toBeNull();
    expect(relationshipKey('an acquaintance')).toBeNull();
    expect(relationshipKey('someone you know')).toBeNull();
  });
});

describe('relationshipsCompatible', () => {
  it('matches the same kind, however it is worded', () => {
    expect(relationshipsCompatible('your sister', 'sibling')).toBe(true);
    expect(relationshipsCompatible('ex', 'your ex-girlfriend')).toBe(true);
    expect(relationshipsCompatible('coworker', 'your coworker')).toBe(true);
  });

  it('lets an unknown or neutral relationship match anything', () => {
    expect(relationshipsCompatible(null, 'your sister')).toBe(true);
    expect(relationshipsCompatible('your coworker', null)).toBe(true);
    expect(relationshipsCompatible('someone', 'your ex')).toBe(true);
    expect(relationshipsCompatible(null, null)).toBe(true);
  });

  it('matches relationships one person can move between', () => {
    expect(relationshipsCompatible('your partner', 'your ex')).toBe(true);
    expect(relationshipsCompatible('your boyfriend', 'your ex-boyfriend')).toBe(true);
    expect(relationshipsCompatible('crush', 'partner')).toBe(true);
    expect(relationshipsCompatible('your friend', 'your best friend')).toBe(true);
    expect(relationshipsCompatible('ex', 'crush')).toBe(true);
    expect(relationshipsCompatible('your boss', 'your coworker')).toBe(true);
    expect(relationshipsCompatible('your boss', 'your teacher')).toBe(true);
    expect(relationshipsCompatible('your neighbor', 'your friend')).toBe(true);
  });

  it('matches a peer at work or school with a friend or a crush, never a boss or teacher', () => {
    expect(relationshipsCompatible('your coworker', 'your friend')).toBe(true);
    expect(relationshipsCompatible('your classmate', 'your crush')).toBe(true);
    expect(relationshipsCompatible('your lab partner', 'your ex')).toBe(true);
    expect(relationshipsCompatible('your teacher', 'your ex')).toBe(false);
    expect(relationshipsCompatible('your boss', 'your best friend')).toBe(false);
  });

  it('never matches family with anything else, or two kinds of relative', () => {
    expect(relationshipsCompatible('your sister', 'your coworker')).toBe(false);
    expect(relationshipsCompatible('your sibling', 'your ex')).toBe(false);
    expect(relationshipsCompatible('your mom', 'your neighbor')).toBe(false);
    expect(relationshipsCompatible('your cousin', 'your best friend')).toBe(false);
    expect(relationshipsCompatible('your sister', 'your mom')).toBe(false);
    expect(relationshipsCompatible('your cousin', 'your aunt')).toBe(false);
    expect(relationshipsCompatible('your sister', 'your sister-in-law')).toBe(false);
    expect(relationshipsCompatible('your older cousin', 'cousin')).toBe(true);
    expect(relationshipsCompatible('a relative', 'your cousin')).toBe(true);
  });
});

describe('relationshipsCompatible, on harder phrasings', () => {
  it('reads an in-law, hyphenated or not, as its own relative', () => {
    expect(relationshipsCompatible('your mother in law', 'your mom')).toBe(false);
    expect(relationshipsCompatible('your mother-in-law', 'your mother in law')).toBe(true);
  });

  it('never makes someone else’s relative the player’s own', () => {
    expect(relationshipsCompatible('your ex’s sister', 'your sister')).toBe(false);
    expect(relationshipsCompatible("your best friend's mom", 'your mom')).toBe(false);
    expect(relationshipCategory("your ex's sister")).toBe('other');
  });

  it('reads an ex-something as what they were, unless that was romance', () => {
    expect(relationshipsCompatible('your ex-boss', 'your crush')).toBe(false);
    expect(relationshipsCompatible('your ex-boss', 'your boss')).toBe(true);
    expect(relationshipsCompatible('your ex-stepbrother', 'your boyfriend')).toBe(false);
    expect(relationshipsCompatible('your ex-stepbrother', 'your ex')).toBe(false);
    expect(relationshipsCompatible('your ex-girlfriend', 'your crush')).toBe(true);
    expect(relationshipsCompatible('your ex from college', 'your partner')).toBe(true);
  });

  it('never matches someone over the player at work or school with someone under them', () => {
    expect(relationshipsCompatible('your teacher', 'your student')).toBe(false);
    expect(relationshipsCompatible('your boss', 'your employee')).toBe(false);
    expect(relationshipsCompatible('your coworker', 'your intern')).toBe(true);
  });

  it('never reads a tennis partner as romance', () => {
    expect(relationshipCategory('your tennis partner')).toBe('other');
    expect(relationshipsCompatible('your tennis partner', 'your coach')).toBe(true);
  });

  it('reads a word like "constructor" as nothing in particular, without throwing', () => {
    expect(relationshipCategory('constructor')).toBe('other');
    expect(relationshipsCompatible('toString', 'your sister')).toBe(false);
  });
});

describe('relationshipCategory', () => {
  it('sorts relationships into the kinds one person can move between', () => {
    for (const type of [
      'your sister',
      'your dad',
      'your older cousin',
      'aunt',
      'your sister-in-law',
    ]) {
      expect(relationshipCategory(type)).toBe('family');
    }
    for (const type of ['partner', 'your crush', 'your ex', 'best friend', 'friend', 'roommate']) {
      expect(relationshipCategory(type)).toBe('romantic_close');
    }
    for (const type of ['boss', 'your coworker', 'classmate', 'your teacher', 'your lab partner']) {
      expect(relationshipCategory(type)).toBe('work_school');
    }
    expect(relationshipCategory('your neighbor')).toBe('other');
    expect(relationshipCategory('a stranger')).toBe('other');
    expect(relationshipCategory('someone')).toBeNull();
    expect(relationshipCategory(null)).toBeNull();
  });
});

describe('pronounsCompatible', () => {
  it('matches the same pronouns, or one unsaid', () => {
    expect(pronounsCompatible('he', 'he')).toBe(true);
    expect(pronounsCompatible(null, 'she')).toBe(true);
    expect(pronounsCompatible('he', 'she')).toBe(false);
    expect(pronounsCompatible('they', 'she')).toBe(false);
  });
});

describe('conflictBetween', () => {
  it('finds none for the same person met in two stories', () => {
    expect(conflictBetween(person(), person())).toBeNull();
  });

  it('keeps two people in one story apart', () => {
    expect(conflictBetween(person({ storylineIds: ['x'] }), person({ storylineIds: ['x'] }))).toBe(
      'same_story'
    );
  });

  it('keeps two different imported contacts apart', () => {
    expect(
      conflictBetween(person({ sourceContactRef: 'c_a' }), person({ sourceContactRef: 'c_b' }))
    ).toBe('contact');
    expect(conflictBetween(person({ sourceContactRef: 'c_a' }), person())).toBeNull();
  });

  it('finds none for a partner who is an ex in the next story', () => {
    expect(
      conflictBetween(
        person({ relationshipType: 'your partner' }),
        person({ relationshipType: 'your ex' })
      )
    ).toBeNull();
  });

  it('keeps different pronouns, and relationships that can\u2019t be one person, apart', () => {
    expect(conflictBetween(person({ pronouns: 'he' }), person({ pronouns: 'she' }))).toBe(
      'pronouns'
    );
    expect(
      conflictBetween(
        person({ relationshipType: 'your sister' }),
        person({ relationshipType: 'your coworker' })
      )
    ).toBe('relationship');
  });
});

describe('pickSurvivor', () => {
  it('keeps the one with the most recent standing change', () => {
    const older = person({ lastChangeAt: day(3), createdAt: day(5) });
    const newer = person({ lastChangeAt: day(4), createdAt: day(1) });
    expect(pickSurvivor([older, newer]).personId).toBe(newer.personId);
  });

  it('prefers anyone with a change over anyone without', () => {
    const changed = person({ lastChangeAt: day(1), createdAt: day(1) });
    const fresh = person({ lastChangeAt: null, createdAt: day(9) });
    expect(pickSurvivor([fresh, changed]).personId).toBe(changed.personId);
  });

  it('keeps the most recently created when nobody has a change', () => {
    const first = person({ createdAt: day(3) });
    const second = person({ createdAt: day(4) });
    expect(pickSurvivor([first, second]).personId).toBe(second.personId);
  });

  it('breaks a tie by id, whatever the order given', () => {
    const a = person({ personId: 'a', createdAt: day(1) });
    const b = person({ personId: 'b', createdAt: day(1) });
    expect(pickSurvivor([b, a]).personId).toBe('a');
    expect(pickSurvivor([a, b]).personId).toBe('a');
  });
});

describe('findDuplicates', () => {
  it('merges two Ivos and two Nessas from two stories into one each', () => {
    const ivo1 = person({ name: 'Ivo', storylineIds: ['dec3'], lastChangeAt: day(3) });
    const ivo2 = person({ name: 'ivo ', storylineIds: ['dec4'], lastChangeAt: day(5) });
    const nessa1 = person({
      name: 'Nessa',
      pronouns: 'she',
      relationshipType: 'your best friend',
      storylineIds: ['dec3'],
      createdAt: day(3),
    });
    const nessa2 = person({
      name: 'NESSA',
      pronouns: 'she',
      relationshipType: null,
      storylineIds: ['dec4'],
      createdAt: day(4),
    });
    const { groups, conflicts } = findDuplicates([ivo1, ivo2, nessa1, nessa2]);
    expect(conflicts).toEqual([]);
    expect(groups).toEqual([
      { survivorId: ivo2.personId, duplicateIds: [ivo1.personId] },
      { survivorId: nessa2.personId, duplicateIds: [nessa1.personId] },
    ]);
  });

  it('merges three of one person into one', () => {
    const people = [person(), person(), person({ relationshipType: null, createdAt: day(9) })];
    const { groups } = findDuplicates(people);
    expect(groups).toHaveLength(1);
    expect(groups[0].survivorId).toBe(people[2].personId);
    expect(groups[0].duplicateIds).toHaveLength(2);
  });

  it('merges Ivo, your partner in one story and your ex in the next', () => {
    const partner = person({ relationshipType: 'your partner', lastChangeAt: day(2) });
    const ex = person({ relationshipType: 'your ex', lastChangeAt: day(5) });
    expect(findDuplicates([partner, ex])).toEqual({
      groups: [{ survivorId: ex.personId, duplicateIds: [partner.personId] }],
      conflicts: [],
    });
  });

  it('never merges across pronouns, whatever the relationships', () => {
    const partner = person({ relationshipType: 'your partner', pronouns: 'he' });
    const ex = person({ relationshipType: 'your ex', pronouns: 'they' });
    expect(findDuplicates([partner, ex])).toEqual({
      groups: [],
      conflicts: [{ personIds: [partner.personId, ex.personId].sort(), reason: 'pronouns' }],
    });
  });

  it('never merges a sister Maya and a coworker Maya, and says so', () => {
    const sister = person({ name: 'Maya', pronouns: 'she', relationshipType: 'your sister' });
    const coworker = person({ name: 'Maya', pronouns: 'she', relationshipType: 'your coworker' });
    expect(findDuplicates([sister, coworker])).toEqual({
      groups: [],
      conflicts: [
        { personIds: [sister.personId, coworker.personId].sort(), reason: 'relationship' },
      ],
    });
  });

  it('in a conflict, merges only those who surely are one person', () => {
    const sister1 = person({ name: 'Maya', pronouns: 'she', relationshipType: 'your sister' });
    const sister2 = person({ name: 'Maya', pronouns: 'she', relationshipType: 'sibling' });
    const coworker = person({ name: 'Maya', pronouns: 'she', relationshipType: 'your coworker' });
    const colleague = person({ name: 'Maya', pronouns: 'she', relationshipType: 'colleague' });
    const boss = person({ name: 'Maya', pronouns: 'she', relationshipType: 'your boss' });
    const unknown = person({ name: 'Maya', pronouns: 'she', relationshipType: null });
    const { groups, conflicts } = findDuplicates([
      sister1,
      sister2,
      coworker,
      colleague,
      boss,
      unknown,
    ]);
    expect(conflicts).toHaveLength(1);
    expect(groups.map((g) => [g.survivorId, ...g.duplicateIds].sort())).toEqual([
      [sister1.personId, sister2.personId].sort(),
      [coworker.personId, colleague.personId].sort(),
    ]);
  });

  it('never merges people in the same story, or with different pronouns', () => {
    expect(
      findDuplicates([person({ storylineIds: ['x'] }), person({ storylineIds: ['x', 'y'] })]).groups
    ).toEqual([]);
    expect(
      findDuplicates([person({ pronouns: 'he' }), person({ pronouns: 'they' })]).groups
    ).toEqual([]);
  });

  it('never merges a ChatGPT story’s real person with an invented one, and says so', () => {
    const real = person({ fromChatGPT: true });
    const invented = person();
    expect(conflictBetween(real, invented)).toBe('chatgpt');
    expect(findDuplicates([real, invented])).toEqual({
      groups: [],
      conflicts: [{ personIds: [real.personId, invented.personId].sort(), reason: 'chatgpt' }],
    });
  });

  it('merges ChatGPT people with each other, and pool people with each other, apart', () => {
    const real1 = person({ fromChatGPT: true, createdAt: day(1) });
    const real2 = person({ fromChatGPT: true, relationshipType: null, createdAt: day(2) });
    const pool1 = person({ createdAt: day(3) });
    const pool2 = person({ createdAt: day(4) });
    const { groups, conflicts } = findDuplicates([real1, pool1, real2, pool2]);
    expect(conflicts.map((c) => c.reason)).toEqual(['chatgpt']);
    expect(groups).toEqual([
      { survivorId: real2.personId, duplicateIds: [real1.personId] },
      { survivorId: pool2.personId, duplicateIds: [pool1.personId] },
    ]);
  });

  it('leaves different names alone, and finds nothing in one person', () => {
    expect(findDuplicates([person({ name: 'Ivo' }), person({ name: 'Iva' })])).toEqual({
      groups: [],
      conflicts: [],
    });
    expect(findDuplicates([person()])).toEqual({ groups: [], conflicts: [] });
  });
});

describe('findReusable', () => {
  it('finds the player’s own person for a role of the same name and relationship', () => {
    const ivo = person();
    expect(findReusable({ name: 'IVO', pronouns: 'he', relationshipType: 'ex' }, [ivo])).toBe(
      ivo.personId
    );
  });

  it('reuses someone whose relationship is unknown, or for a role whose is', () => {
    const unknown = person({ relationshipType: null });
    expect(
      findReusable({ name: 'Ivo', pronouns: 'he', relationshipType: 'your ex' }, [unknown])
    ).toBe(unknown.personId);
    const ex = person();
    expect(findReusable({ name: 'Ivo', pronouns: null, relationshipType: null }, [ex])).toBe(
      ex.personId
    );
  });

  it('reuses last story\u2019s partner for this story\u2019s ex', () => {
    const partner = person({ relationshipType: 'your boyfriend' });
    expect(
      findReusable({ name: 'Ivo', pronouns: 'he', relationshipType: 'your ex' }, [partner])
    ).toBe(partner.personId);
  });

  it('makes someone new for a relationship that can\u2019t be them, other pronouns or name', () => {
    const ivo = person();
    expect(
      findReusable({ name: 'Ivo', pronouns: 'he', relationshipType: 'your brother' }, [ivo])
    ).toBeNull();
    expect(
      findReusable({ name: 'Ivo', pronouns: 'he', relationshipType: 'your teacher' }, [ivo])
    ).toBeNull();
    expect(
      findReusable({ name: 'Ivo', pronouns: 'she', relationshipType: 'your ex' }, [ivo])
    ).toBeNull();
    expect(
      findReusable({ name: 'Ivan', pronouns: 'he', relationshipType: 'your ex' }, [ivo])
    ).toBeNull();
  });

  it('among duplicates, takes the one a merge would keep', () => {
    const older = person({ lastChangeAt: day(2) });
    const newer = person({ lastChangeAt: day(6) });
    expect(
      findReusable({ name: 'Ivo', pronouns: 'he', relationshipType: 'ex' }, [older, newer])
    ).toBe(newer.personId);
  });

  it('makes someone new when the matches could be different people', () => {
    const sister = person({ name: 'Maya', pronouns: 'she', relationshipType: 'your sister' });
    const coworker = person({ name: 'Maya', pronouns: 'she', relationshipType: 'your coworker' });
    expect(
      findReusable({ name: 'Maya', pronouns: 'she', relationshipType: null }, [sister, coworker])
    ).toBeNull();
    expect(
      findReusable({ name: 'Maya', pronouns: 'she', relationshipType: 'sister' }, [
        sister,
        coworker,
      ])
    ).toBe(sister.personId);
  });
});

describe('mergedRelationshipType', () => {
  it('keeps the survivor’s, unless it says nothing', () => {
    expect(mergedRelationshipType(['your ex', 'ex'])).toBe('your ex');
    expect(mergedRelationshipType([null, 'your sister'])).toBe('your sister');
    expect(mergedRelationshipType(['someone', 'your sister'])).toBe('your sister');
    expect(mergedRelationshipType(['someone', null])).toBe('someone');
    expect(mergedRelationshipType([null, null])).toBeNull();
  });
});

describe('newestRelationshipType', () => {
  it('takes the relationship from the most recently active story', () => {
    expect(
      newestRelationshipType([
        { relationshipType: 'your partner', storyActiveAt: day(2) },
        { relationshipType: 'your ex', storyActiveAt: day(5) },
      ])
    ).toBe('your ex');
    expect(
      newestRelationshipType([
        { relationshipType: 'your ex', storyActiveAt: day(5) },
        { relationshipType: 'your partner', storyActiveAt: day(2) },
      ])
    ).toBe('your ex');
  });

  it('skips one that says nothing, however new', () => {
    expect(
      newestRelationshipType([
        { relationshipType: 'someone', storyActiveAt: day(9) },
        { relationshipType: 'your partner', storyActiveAt: day(2) },
      ])
    ).toBe('your partner');
    expect(
      newestRelationshipType([
        { relationshipType: null, storyActiveAt: day(9) },
        { relationshipType: 'someone', storyActiveAt: null },
      ])
    ).toBe('someone');
    expect(newestRelationshipType([{ relationshipType: null, storyActiveAt: null }])).toBeNull();
  });

  it('keeps the first given (the survivor) on a tie or with no times', () => {
    expect(
      newestRelationshipType([
        { relationshipType: 'your crush', storyActiveAt: null },
        { relationshipType: 'your ex', storyActiveAt: null },
      ])
    ).toBe('your crush');
  });
});

describe('mergedTier', () => {
  it('keeps the higher tier', () => {
    expect(mergedTier(['supporting', 'main'])).toBe('main');
    expect(mergedTier([null, 'extra'])).toBe('extra');
    expect(mergedTier([null, null])).toBeNull();
  });
});

describe('mergedFacts', () => {
  const fact = (id: string, content: string, at: number) => ({ id, content, createdAt: day(at) });

  it('tidies old facts so they read cleanly', () => {
    expect(mergedFacts([fact('a', 'Knows you read the texts.', 1)])).toEqual({
      rewrite: [{ id: 'a', content: 'you read the texts' }],
      remove: [],
    });
  });

  it('keeps one of the same fact from two people, the newest', () => {
    const result = mergedFacts([
      fact('old', 'Knows you still want the house.', 1),
      fact('new', 'you still want the house', 2),
      fact('other', 'you covered for her', 3),
    ]);
    expect(result).toEqual({ rewrite: [], remove: ['old'] });
  });

  it('drops a fact that is empty once tidied', () => {
    expect(mergedFacts([fact('a', 'Knows', 1), fact('b', '  ', 2)]).remove.sort()).toEqual([
      'a',
      'b',
    ]);
  });

  it('keeps only the newest facts, up to the cap', () => {
    const facts = Array.from({ length: MAX_FACTS_PER_PERSON + 3 }, (_, i) =>
      fact(`f${String(i).padStart(2, '0')}`, `you did thing ${i}`, i + 1)
    );
    const { remove } = mergedFacts(facts);
    expect(remove.sort()).toEqual(['f00', 'f01', 'f02']);
  });
});

describe('someone known only by their role', () => {
  it('is never merged with another of the same role: two "your ex" are two people', () => {
    const a = person({ name: 'your ex', relationshipType: 'your ex', fromChatGPT: true });
    const b = person({ name: 'your ex', relationshipType: 'your ex', fromChatGPT: true });
    expect(findDuplicates([a, b]).groups).toEqual([]);
  });

  it('is never reused for a role by name, nor a role given to them by name', () => {
    const unnamed = person({ name: 'a guy from class', relationshipType: 'a guy from class' });
    expect(
      findReusable(
        { name: 'a guy from class', pronouns: 'he', relationshipType: 'a guy from class' },
        [unnamed]
      )
    ).toBeNull();
  });

  it('leaves named people merging as before', () => {
    const a = person({ name: 'Ivo' });
    const b = person({ name: 'ivo' });
    expect(findDuplicates([a, b]).groups).toHaveLength(1);
  });
});
