import { describe, expect, it } from 'vitest';
import {
  conflictBetween,
  findDuplicates,
  findReusable,
  mergedFacts,
  mergedRelationshipType,
  mergedTier,
  normalizeName,
  pickSurvivor,
  pronounsCompatible,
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

  it('never matches two different relationships', () => {
    expect(relationshipsCompatible('your sister', 'your coworker')).toBe(false);
    expect(relationshipsCompatible('ex', 'crush')).toBe(false);
    expect(relationshipsCompatible('your friend', 'your best friend')).toBe(false);
    expect(relationshipsCompatible('your boss', 'your teacher')).toBe(false);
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

  it('keeps different pronouns and relationships apart', () => {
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
    const unknown = person({ name: 'Maya', pronouns: 'she', relationshipType: null });
    const { groups, conflicts } = findDuplicates([sister1, sister2, coworker, unknown]);
    expect(conflicts).toHaveLength(1);
    expect(groups).toHaveLength(1);
    expect([groups[0].survivorId, ...groups[0].duplicateIds].sort()).toEqual(
      [sister1.personId, sister2.personId].sort()
    );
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

  it('makes someone new for a different relationship, pronouns or name', () => {
    const ivo = person();
    expect(
      findReusable({ name: 'Ivo', pronouns: 'he', relationshipType: 'your coworker' }, [ivo])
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
