import { describe, expect, it } from 'vitest';
import {
  cellsFor,
  DRIFTING_MARK,
  movedBy,
  movedFor,
  pickRemembered,
  REMEMBER_CLOSENESS,
  STANDING_CELLS,
  standingOnScreen,
  worthRemembering,
  type SettledChange,
} from './on-screen';
import { baselineFor } from './standing';

describe('cellsFor', () => {
  it('turns closeness into 0–10 cells, nearest cell', () => {
    expect(cellsFor(0)).toBe(0);
    expect(cellsFor(4)).toBe(0);
    expect(cellsFor(5)).toBe(1);
    expect(cellsFor(35)).toBe(4);
    expect(cellsFor(64)).toBe(6);
    expect(cellsFor(100)).toBe(STANDING_CELLS);
  });

  it('never leaves the bar, whatever it is given', () => {
    expect(cellsFor(-20)).toBe(0);
    expect(cellsFor(140)).toBe(10);
    expect(cellsFor(Number.NaN)).toBe(0);
  });
});

describe('standingOnScreen', () => {
  it('before any choice: the relationship’s baseline bar, and no words', () => {
    expect(
      standingOnScreen({ recorded: null, latest: null, relationshipType: 'your ex', unmet: [] })
    ).toEqual({
      cells: cellsFor(baselineFor('ex').closeness),
      line: null,
      remembers: null,
      moved: null,
    });
    // Nothing recorded about what they are: the neutral start.
    expect(
      standingOnScreen({ recorded: null, latest: null, relationshipType: null, unmet: [] }).cells
    ).toBe(cellsFor(baselineFor(null).closeness));
  });

  it('once recorded: closeness as cells, the line and the memory', () => {
    expect(
      standingOnScreen({
        recorded: { closeness: 72, line: 'warming to you again', memory: 'you came to the party' },
        latest: { closenessDelta: 4, source: 'consequence' },
        relationshipType: 'your ex',
        unmet: [],
      })
    ).toEqual({
      cells: 7,
      line: 'warming to you again',
      remembers: 'you came to the party',
      moved: 'closer',
    });
  });

  it('drops words naming someone not yet met, keeping the bar', () => {
    expect(
      standingOnScreen({
        recorded: {
          closeness: 40,
          line: 'hurt you chose Jordan',
          memory: 'you lied for her',
        },
        latest: { closenessDelta: -3, source: 'consequence' },
        relationshipType: null,
        unmet: ['Jordan'],
      })
    ).toEqual({ cells: 4, line: null, remembers: 'you lied for her', moved: 'further' });
  });
});

describe('movedBy', () => {
  it('is which way closeness last moved, or null when it did not', () => {
    expect(movedBy(3)).toBe('closer');
    expect(movedBy(-1)).toBe('further');
    expect(movedBy(0)).toBeNull();
    expect(movedBy(null)).toBeNull();
  });

  it('is null on the bar when the latest change left closeness alone', () => {
    expect(
      standingOnScreen({
        recorded: { closeness: 50, line: 'quiet', memory: null },
        latest: { closenessDelta: 0, source: 'consequence' },
        relationshipType: null,
        unmet: [],
      }).moved
    ).toBeNull();
  });
});

describe('drifting (stage 2, unit 1)', () => {
  const choice = (closenessDelta: number) => ({ closenessDelta, source: 'consequence' as const });
  const drift = (closenessDelta: number) => ({ closenessDelta, source: 'drift' as const });

  it('says drifting once drift not written down reaches the mark, whatever came before', () => {
    expect(movedFor(DRIFTING_MARK, choice(4))).toBe('drifting');
    expect(movedFor(DRIFTING_MARK + 5, null)).toBe('drifting');
  });

  it('below the mark, shows the last choice as before', () => {
    expect(movedFor(DRIFTING_MARK - 1, choice(4))).toBe('closer');
    expect(movedFor(0, choice(-2))).toBe('further');
    expect(movedFor(0, null)).toBeNull();
  });

  it('keeps drifting after the drift is written down, until a choice moves them', () => {
    expect(movedFor(0, drift(-DRIFTING_MARK))).toBe('drifting');
    // A small drift written down is never shown as further (red).
    expect(movedFor(0, drift(-(DRIFTING_MARK - 1)))).toBeNull();
    // A choice since: its own way.
    expect(movedFor(0, choice(0))).toBeNull();
  });

  it('draws the bar from the drifted closeness, with the drifting mark', () => {
    expect(
      standingOnScreen({
        recorded: { closeness: 62, line: 'busy lately', memory: null },
        latest: choice(5),
        pendingDrift: 8,
        relationshipType: 'your best friend',
        unmet: [],
      })
    ).toEqual({ cells: 6, line: 'busy lately', remembers: null, moved: 'drifting' });
  });
});

const change = (over: Partial<SettledChange> = {}): SettledChange => ({
  id: 'c1',
  personId: 'maya',
  turnId: 't1',
  closenessDelta: 0,
  memory: null,
  createdAt: new Date('2026-12-01T10:00:00Z'),
  ...over,
});

describe('worthRemembering', () => {
  it('is a new memory, or closeness moved by 5 or more either way', () => {
    expect(worthRemembering(change({ memory: 'you covered for her' }))).toBe(true);
    expect(worthRemembering(change({ closenessDelta: REMEMBER_CLOSENESS }))).toBe(true);
    expect(worthRemembering(change({ closenessDelta: -REMEMBER_CLOSENESS }))).toBe(true);
    expect(worthRemembering(change({ closenessDelta: REMEMBER_CLOSENESS - 1 }))).toBe(false);
    expect(worthRemembering(change({ closenessDelta: -4 }))).toBe(false);
    expect(worthRemembering(change())).toBe(false);
  });
});

describe('pickRemembered', () => {
  const met = new Set(['maya', 'jordan']);

  it('is nothing when nothing is worth remembering', () => {
    expect(pickRemembered([change({ closenessDelta: 3 })], met)).toBeNull();
    expect(pickRemembered([], met)).toBeNull();
  });

  it('keeps one, a new memory first, then the biggest move, then the newest', () => {
    const memory = change({ id: 'memory', memory: 'you told her', closenessDelta: 1 });
    const big = change({ id: 'big', personId: 'jordan', closenessDelta: -9 });
    const small = change({ id: 'small', closenessDelta: 5 });
    expect(pickRemembered([small, big, memory], met)?.id).toBe('memory');
    expect(pickRemembered([small, big], met)?.id).toBe('big');

    const older = change({ id: 'older', closenessDelta: 6 });
    const newer = change({
      id: 'newer',
      closenessDelta: -6,
      createdAt: new Date('2026-12-01T10:05:00Z'),
    });
    expect(pickRemembered([older, newer], met)?.id).toBe('newer');
  });

  it('never picks someone not met in the story', () => {
    const unmet = change({ id: 'unmet', personId: 'theo', memory: 'you never called' });
    expect(pickRemembered([unmet], met)).toBeNull();
    const metOne = change({ id: 'met', closenessDelta: 5 });
    expect(pickRemembered([unmet, metOne], met)?.id).toBe('met');
  });
});
