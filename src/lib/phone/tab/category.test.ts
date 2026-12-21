import { describe, expect, it } from 'vitest';
import { TAB_CATEGORIES, entryCategory, tabCategory } from './category';

describe('a life entry’s category', () => {
  it('is one of six words, and anything else is other', () => {
    expect([...TAB_CATEGORIES]).toEqual(['home', 'work', 'person', 'shopping', 'health', 'other']);
    for (const category of TAB_CATEGORIES) expect(tabCategory(category)).toBe(category);
    for (const not of [null, undefined, '', 'rent', 'HOME', 3, {}]) {
      expect(tabCategory(not)).toBe('other');
    }
  });

  it('is the outcome writer’s pick on an entry an outcome wrote, other when it gave none', () => {
    const wrote = { fromOutcome: true, person: null, merchant: null };
    expect(entryCategory({ ...wrote, category: 'home' })).toBe('home');
    expect(entryCategory({ ...wrote, category: 'health' })).toBe('health');
    expect(entryCategory({ ...wrote, category: null })).toBe('other');
    expect(entryCategory(wrote)).toBe('other');
    expect(entryCategory({ ...wrote, category: 'groceries' })).toBe('other');
  });

  it('follows the surface on a bank beat: a person is person, a merchant shopping', () => {
    const person = { id: 'p1' };
    expect(entryCategory({ person, merchant: null })).toBe('person');
    expect(entryCategory({ person: null, merchant: 'corner deli' })).toBe('shopping');
    expect(entryCategory({ person: null, merchant: null })).toBe('other');
    // The surface decides, whatever else is on the entry.
    expect(entryCategory({ person, merchant: null, category: 'home' })).toBe('person');
  });
});
