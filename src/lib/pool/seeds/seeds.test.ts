import { describe, expect, it } from 'vitest';
import { SEED_AUDIENCE, SEED_STORIES } from '.';

describe('seed audience', () => {
  it('says who "you" is in every seed, and in nothing that is not a seed', () => {
    expect(Object.keys(SEED_AUDIENCE).sort()).toEqual(Object.keys(SEED_STORIES).sort());
  });
});
