import { describe, expect, it } from 'vite-plus/test';
import { limitOf } from '../src/sheet-size.ts';

describe('how tall what an iOS sheet holds may be (#1518)', () => {
  const most = 760;

  it('leaves the content its own height while the sheet gives it that', () => {
    expect(limitOf({ wanted: 0, room: 0, most, tall: false })).toBe(most);
    expect(limitOf({ wanted: 300, room: 300, most, tall: false })).toBe(most);
    // A point less is rounding.
    expect(limitOf({ wanted: 300, room: 299, most, tall: false })).toBe(most);
  });

  it('holds it to what can be seen, over the keyboard or in a smaller sheet', () => {
    expect(limitOf({ wanted: 700, room: 420, most, tall: false })).toBe(420);
  });

  it('has a tall one fill what can be seen', () => {
    expect(limitOf({ wanted: 0, room: 740, most, tall: true })).toBe(740);
    expect(limitOf({ wanted: 0, room: 420, most, tall: true })).toBe(420);
    expect(limitOf({ wanted: 0, room: 0, most, tall: true })).toBe(most);
  });
});
