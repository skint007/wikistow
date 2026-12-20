import { PluginError } from '@wikistow/plugin-sdk';
import { describe, expect, it } from 'vite-plus/test';
import {
  accessNarrows,
  accessPlaces,
  checkedSettings,
  offStill,
  placeOf,
  plainTyped,
  sameTyped,
  TypedEntry,
  typedText,
  typedValue,
  withScope,
  type TypedField,
} from '../src/plugin-manage.ts';

const words = { wholeSpace: (name: string) => `${name} (whole space)`, unreadable: () => '?' };

describe('the places a plugin can be given', () => {
  const places = accessPlaces(
    [
      {
        spaceId: 's1',
        top: 'Home',
        folders: [
          { id: 'f1', parentId: null, name: 'Notes' },
          { id: 'f2', parentId: 'f1', name: null },
        ],
      },
      { spaceId: 's2', top: null, folders: [{ id: 'f3', parentId: 'gone', name: 'Shared' }] },
    ],
    words,
  );

  it('lists each space held whole, then each folder by its path', () => {
    expect(places.map(({ value, label }) => [value, label])).toEqual([
      ['s1:', 'Home (whole space)'],
      ['s1:f1', 'Home / Notes'],
      ['s1:f2', 'Home / Notes / ?'],
      ['s2:f3', 'Shared'],
    ]);
  });

  it('finds where a scope is, or nothing for a place no longer listed', () => {
    expect(placeOf(places, { spaceId: 's1', folderId: 'f1', access: 'read' })?.label).toBe(
      'Home / Notes',
    );
    expect(placeOf(places, { spaceId: 's1', folderId: null, access: 'read' })?.value).toBe('s1:');
    expect(placeOf(places, { spaceId: 's9', folderId: null, access: 'read' })).toBeNull();
  });
});

describe('a plugin’s page access', () => {
  const at = { spaceId: 's1', folderId: 'f1' };

  it('gives a place in place of what it had there', () => {
    const before = [
      { spaceId: 's1', folderId: 'f1', access: 'read' as const },
      { spaceId: 's2', folderId: null, access: 'read' as const },
    ];
    expect(withScope(before, at, 'write', 'write')).toEqual([
      { spaceId: 's2', folderId: null, access: 'read' },
      { spaceId: 's1', folderId: 'f1', access: 'write' },
    ]);
  });

  it('is capped by what its manifest asks for', () => {
    expect(withScope([], at, 'write', 'read')).toEqual([{ ...at, access: 'read' }]);
  });
});

describe('a plugin’s settings', () => {
  const fields = [
    { key: 'size', label: 'Size', type: 'number' as const, min: 1, max: 10 },
    { key: 'mode', label: 'Mode', type: 'choice' as const, options: [{ value: 'a', label: 'A' }] },
  ];

  it('keeps a change on what is stored, dropping values its fields no longer take', () => {
    const kept = checkedSettings(fields, { size: 40, mode: 'a', other: 1 }, (fitting) => ({
      ...fitting,
      size: 3,
    }));
    expect(kept).toEqual({ mode: 'a', other: 1, size: 3 });
    expect(checkedSettings(fields, { size: 40 }, (fitting) => fitting)).toEqual({});
  });

  it('refuses one its fields don’t take, one that isn’t an object, and one too large', () => {
    const refusal = (next: unknown) => {
      try {
        checkedSettings(fields, {}, () => next);
      } catch (error) {
        return error instanceof PluginError ? error.code : 'other';
      }
      return 'kept';
    };
    expect(refusal({ size: 11 })).toBe('invalid');
    expect(refusal({ mode: 'b' })).toBe('invalid');
    expect(refusal([1])).toBe('invalid');
    expect(refusal({ text: 'x'.repeat(17 * 1024) })).toBe('too-large');
    expect(refusal({ size: 10 })).toBe('kept');
  });

  it('reads what is typed in a number field by its value', () => {
    const field: TypedField = { key: 'n', label: 'N', type: 'number', min: 1, max: 10 };
    expect(sameTyped(field, '7.0', '7')).toBe(true);
    expect(sameTyped(field, '', '0')).toBe(false);
    expect(plainTyped(field, '05')).toBe('5');
    expect(typedValue(field, '5')).toBe(5);
    expect(typedValue(field, '11')).toBeNull();
    expect(typedValue(field, ' ')).toBeNull();
    expect(typedValue(field, 'x')).toBeNull();
    const text: TypedField = { key: 't', label: 'T', type: 'text' };
    expect(typedValue(text, '')).toBe('');
    expect(sameTyped(text, '7.0', '7')).toBe(false);
    expect(typedText(3)).toBe('3');
    expect(typedText(true)).toBe('');
  });
});

describe('a text or number field as it is typed and saved', () => {
  const field: TypedField = { key: 'n', label: 'N', type: 'text' };

  it('keeps a later edit while an earlier save lands, so a failing later save loses nothing', () => {
    const entry = new TypedEntry(field, '');
    entry.type('First');
    const first = entry.commit();
    entry.type('Second');
    const second = entry.commit();
    expect([first?.value, second?.value]).toEqual(['First', 'Second']);
    // The first lands: what is typed since stays.
    first?.settle(true);
    entry.shown('First');
    expect(entry.text).toBe('Second');
    second?.settle(false);
    expect(entry.text).toBe('Second');
    // Refused, it can be sent again.
    expect(entry.commit()?.value).toBe('Second');
  });

  it('sends nothing for what was sent or stored, and takes a value from elsewhere when nothing was typed', () => {
    const entry = new TypedEntry(field, 'a');
    expect(entry.commit()).toBeNull();
    entry.type('b');
    const sent = entry.commit();
    expect(entry.commit()).toBeNull();
    sent?.settle(true);
    entry.shown('b');
    entry.shown('c');
    expect(entry.text).toBe('c');
  });

  it('says a number that doesn’t fit, and shows one that does as stored', () => {
    const entry = new TypedEntry({ key: 'n', label: 'N', type: 'number', max: 9 }, '3');
    entry.type('12');
    expect(entry.commit()).toBeNull();
    expect(entry.wrong).toBe(true);
    entry.type('03');
    expect(entry.commit()).toBeNull();
    expect([entry.wrong, entry.text]).toEqual([false, '3']);
  });
});

it('forgets a plugin off here once the account no longer approves it', () => {
  expect(offStill(['a', 'b'], [{ id: 'b' }])).toEqual(['b']);
});

describe('whether page access narrowed (#1470)', () => {
  const scope = (spaceId: string, folderId: string | null, access: 'read' | 'write' = 'read') => ({
    spaceId,
    folderId,
    access,
  });

  it('counts a place taken away, or writing there', () => {
    expect(accessNarrows([scope('s', null)], [])).toBe(true);
    expect(accessNarrows([scope('s', 'f')], [scope('s', 'g')])).toBe(true);
    expect(accessNarrows([scope('s', null)], [scope('s', 'f')])).toBe(true);
    expect(accessNarrows([scope('s', null, 'write')], [scope('s', null)])).toBe(true);
  });

  it('counts the same, or more, as not narrowed', () => {
    expect(accessNarrows([], [scope('s', null)])).toBe(false);
    expect(accessNarrows([scope('s', 'f')], [scope('s', 'f')])).toBe(false);
    expect(accessNarrows([scope('s', 'f')], [scope('s', null)])).toBe(false);
    expect(accessNarrows([scope('s', 'f')], [scope('s', 'f', 'write')])).toBe(false);
    expect(
      accessNarrows([scope('s', 'f'), scope('t', null)], [scope('t', null), scope('s', 'f')]),
    ).toBe(false);
  });
});
