import { describe, expect, it } from 'vitest';
import { normalisedWords, quotesTyped } from './quote-guard';

describe('the crossing quote guard', () => {
  const typed = ['Honestly?? I never wanted the key back, I just wanted you to ask'];

  it('normalises case, accents, punctuation and apostrophes', () => {
    expect(normalisedWords("Don't  CAFÉ, ok?!")).toEqual(['dont', 'cafe', 'ok']);
  });

  it('reads every apostrophe alike, the modifier letter too', () => {
    for (const mark of ["'", '’', '‘', 'ʼ', '‛', '＇', '´', '`']) {
      expect(normalisedWords(`don${mark}t go`)).toEqual(['dont', 'go']);
    }
  });

  it('drops a beat that repeats five of their words in a row', () => {
    expect(quotesTyped('You told Maya: "i never wanted the KEY back."', typed)).toBe(true);
    expect(quotesTyped('She heard you never wanted the key back.', typed)).toBe(true);
    expect(
      quotesTyped('She heard you never wanted the key back.', ['I never wanted the key backʼ'])
    ).toBe(true);
  });

  it('keeps a paraphrase, and four words in a row of a longer reply', () => {
    expect(quotesTyped('You told Maya the key was never the point.', typed)).toBe(false);
    expect(quotesTyped('You never wanted the spare key', typed)).toBe(false);
  });

  it('takes a reply of 3 or 4 words as one run, whole', () => {
    expect(quotesTyped('Maya read "ur so dramatic" and laughed.', ['ur so dramatic'])).toBe(true);
    expect(quotesTyped('Maya read "ur so dramatic" and laughed.', ['ur so dramatic lol'])).toBe(
      false
    );
    expect(quotesTyped('You said you’re not coming. Then left.', ['youre not coming'])).toBe(true);
    expect(quotesTyped('Maya thinks you are so dramatic.', ['ur so dramatic'])).toBe(false);
  });

  it('never matches a reply under 3 words', () => {
    expect(quotesTyped('You said ok fine and left.', ['ok fine'])).toBe(false);
  });

  it('checks every reply typed in the story', () => {
    const replies = ['what', 'i never wanted the key back', 'see you saturday then'];
    expect(quotesTyped('She knows you never wanted the key back.', replies)).toBe(true);
    expect(quotesTyped('Plans for see you saturday then.', replies)).toBe(true);
    expect(quotesTyped('Nothing was said.', replies)).toBe(false);
    expect(quotesTyped('Anything', [])).toBe(false);
  });
});
