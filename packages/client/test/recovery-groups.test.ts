import { describe, expect, it } from 'vite-plus/test';
import { groupsTyped, pickGroups, recoveryGroups } from '../src/recovery-groups.ts';

describe('the recovery key typed back', () => {
  it('asks for two different groups of the key, in order', () => {
    for (const random of [0, 0.3, 0.6, 0.99]) {
      const [first, second] = pickGroups(16, () => random);
      expect(first).toBeLessThan(second);
      expect(second).toBeLessThan(16);
    }
  });

  it('takes the groups typed back, spacing and capitals aside', () => {
    const groups = recoveryGroups('ab12-cd34-ef56');
    expect(groups).toEqual(['ab12', 'cd34', 'ef56']);
    expect(groupsTyped(groups, [0, 2], [' AB12 ', 'ef56'])).toBe(true);
    expect(groupsTyped(groups, [0, 2], ['ab12', 'cd34'])).toBe(false);
    expect(groupsTyped(groups, [0, 2], ['ab12'])).toBe(false);
  });
});
