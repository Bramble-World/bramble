import { describe, expect, it } from 'vitest';
import { normalisedWords, quotesTyped } from './quote-guard';

describe('the crossing quote guard', () => {
  const typed = 'Honestly?? I never wanted the key back, I just wanted you to ask';

  it('normalises case, accents, punctuation and apostrophes', () => {
    expect(normalisedWords("Don't  CAFÉ, ok?!")).toEqual(['dont', 'cafe', 'ok']);
  });

  it('drops a beat that repeats five of their words in a row', () => {
    expect(quotesTyped('You told Maya: "i never wanted the KEY back."', typed)).toBe(true);
    expect(quotesTyped('She heard you never wanted the key back.', typed)).toBe(true);
  });

  it('keeps a paraphrase, and four words in a row', () => {
    expect(quotesTyped('You told Maya the key was never the point.', typed)).toBe(false);
    expect(quotesTyped('You never wanted the spare key', typed)).toBe(false);
  });

  it('never fires on a reply under five words', () => {
    expect(quotesTyped('ok fine see you', 'ok fine see you')).toBe(false);
  });
});
