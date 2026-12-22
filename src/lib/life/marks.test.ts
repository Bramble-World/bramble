import { describe, expect, it } from 'vitest';
import { marksToStore, readMarks } from './marks';

describe("a beat's life marks", () => {
  it("keep the situation's area", () => {
    expect(readMarks({ area: 'love' })).toEqual({ area: 'love' });
    expect(marksToStore({ area: 'friends' })).toEqual({ area: 'friends' });
  });

  it('read beats from before areas as having none', () => {
    expect(readMarks({ endsStage: true, hook: 'next' }).area).toBeUndefined();
    expect(readMarks(null)).toEqual({});
  });

  it('drop an area this build cannot read, never the other marks', () => {
    const marks = readMarks({ endsStage: true, area: 'space travel' });
    expect(marks.endsStage).toBe(true);
    expect(marks.area).toBeUndefined();
  });
});
