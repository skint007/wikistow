import { describe, expect, it } from 'vite-plus/test';
import { createElement, Fragment, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { bytes, count, day, dayTime, listed, listedNodes, time } from '../src/lib/format.ts';

// One way to write each (#872). Dates follow the browser's language, so the
// checks compare with that language's own medium style.

describe('dates', () => {
  const at = new Date(2026, 11, 4, 14, 5);
  const medium = at.toLocaleDateString(undefined, { dateStyle: 'medium' });

  it('read a Date, milliseconds and an ISO string alike', () => {
    expect(day(at)).toBe(medium);
    expect(day(at.getTime())).toBe(medium);
    expect(day(at.toISOString())).toBe(medium);
  });

  it('give the day with no time', () => {
    expect(day(at)).not.toContain(time(at));
  });

  it('give a day and time as the day with the short time', () => {
    expect(dayTime(at)).toContain(medium);
    expect(dayTime(at)).toContain(time(at));
    expect(time(at)).toBe(at.toLocaleTimeString(undefined, { timeStyle: 'short' }));
  });
});

describe('sizes', () => {
  it('give kilobytes rounded up below a megabyte', () => {
    expect(bytes(0)).toBe('0 KB');
    expect(bytes(1)).toBe('1 KB');
    expect(bytes(1024)).toBe('1 KB');
    expect(bytes(1025)).toBe('2 KB');
    expect(bytes(512 * 1024)).toBe('512 KB');
    expect(bytes(1023 * 1024)).toBe('1,023 KB');
  });

  it('never say 1,024 KB: just under a megabyte is 1 MB', () => {
    expect(bytes(1024 * 1024 - 1)).toBe('1 MB');
    expect(bytes(1024 * 1024)).toBe('1 MB');
  });

  it('give megabytes to one place below 10, whole from there', () => {
    expect(bytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(bytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(bytes(9.94 * 1024 * 1024)).toBe('9.9 MB');
    expect(bytes(9.96 * 1024 * 1024)).toBe('10 MB');
    expect(bytes(24.4 * 1024 * 1024)).toBe('24 MB');
    expect(bytes(1000 * 1024 * 1024)).toBe('1,000 MB');
  });

  it('give gigabytes from where megabytes would round to 1,024', () => {
    expect(bytes(1023.6 * 1024 * 1024)).toBe('1 GB');
    expect(bytes(1.2 * 1024 ** 3)).toBe('1.2 GB');
    expect(bytes(12 * 1024 ** 3)).toBe('12 GB');
  });
});

describe('counts', () => {
  it('say one, else the plural, with thousands grouped', () => {
    expect(count(1, 'plugin')).toBe('1 plugin');
    expect(count(2, 'plugin')).toBe('2 plugins');
    expect(count(0, 'page')).toBe('0 pages');
    expect(count(1204, 'page')).toBe('1,204 pages');
    expect(count(3, 'match', 'matches')).toBe('3 matches');
  });
});

describe('lists', () => {
  it('join with commas and a final and', () => {
    expect(listed([])).toBe('');
    expect(listed(['phones'])).toBe('phones');
    expect(listed(['phones', 'tablets'])).toBe('phones and tablets');
    expect(listed(['a', 'b', 'c'])).toBe('a, b, and c');
  });

  it('join things drawn the same way, each in its place', () => {
    const drawn = (names: string[]) =>
      renderToStaticMarkup(
        createElement(
          Fragment,
          null,
          listedNodes(names.map((name) => createElement('b', { key: name }, name))),
        ),
      );
    expect(drawn([])).toBe('');
    expect(drawn(['Sam'])).toBe('<b>Sam</b>');
    expect(drawn(['Sam', 'Rita'])).toBe('<b>Sam</b> and <b>Rita</b>');
    expect(drawn(['Sam', 'Rita', 'Ola'])).toBe('<b>Sam</b>, <b>Rita</b>, and <b>Ola</b>');
  });

  it('keep each drawn item under its own key, so one that moves stays the same node', () => {
    const keys = (names: string[]) =>
      listedNodes(names.map((name) => createElement('b', { key: name }, name))).flatMap((node) =>
        isValidElement(node) && node.type === Fragment ? [node.key] : [],
      );
    const both = keys(['Rita', 'Ola']);
    const after = keys(['Ola']);
    expect(after[0]).toBe(both[2]);
    expect(new Set(keys(['Sam', 'Rita', 'Ola'])).size).toBe(5);
  });
});
