import { describe, expect, it } from 'vitest';
import { isRoleName, roleName } from './role-name';

describe('roleName', () => {
  it('is the relationship as given, lowercase, on one line, without end punctuation', () => {
    expect(roleName('A guy from  class.')).toBe('a guy from class');
    expect(roleName('Someone you used to talk to')).toBe('someone you used to talk to');
  });

  it('is always more than one word, so it never reads as a first name', () => {
    expect(roleName('ex')).toBe('your ex');
    expect(roleName('Crush')).toBe('your crush');
    expect(roleName('someone')).toBe('someone you know');
    for (const role of ['ex', 'crush', 'someone', 'a guy from class']) {
      expect(isRoleName(roleName(role))).toBe(true);
    }
  });

  it('is empty with nothing to go on', () => {
    expect(roleName(null)).toBe('');
    expect(roleName('  ')).toBe('');
  });
});

describe('isRoleName', () => {
  it('reads a role as one, and a first name as a name', () => {
    expect(isRoleName('a guy from class')).toBe(true);
    expect(isRoleName('your ex')).toBe(true);
    for (const name of ['Maya', 'maya', 'Mary Ann', 'Mom', 'mom', 'Jordan Lee', '', '  ']) {
      expect(isRoleName(name)).toBe(false);
    }
  });
});
