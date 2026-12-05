import type { SpaceId } from '@wikistow/client';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import type { ListedCopy } from '../src/data/queries';
import { i18n } from '../src/i18n';
import { placesOf, readsAs } from '../src/page/published-copies-model';

const space = 'space-1' as SpaceId;
const blocked: ListedCopy = { spaceId: space, spaceName: null, copy: { state: 'blocked' } };
const holding = (roots: number) => ({
  spaces: new Set<string>(),
  folders: new Map([[space as string, Array.from({ length: roots }, (_, i) => `F${i + 1}`)]]),
});

describe('placesOf', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('names a space it can’t read by the folders shared there, one or many', () => {
    const t = i18n.getFixedT('en', 'page');
    const one = placesOf([blocked], holding(1), t).get(space);
    expect(one && readsAs(one.steps)).toBe('The space holding F1 (a folder shared with you)');
    expect(one?.inSentence).toBe('the space holding F1 (a folder shared with you)');
    const many = placesOf([blocked], holding(2), t).get(space);
    expect(many && readsAs(many.steps)).toBe('The space holding F1, F2 (folders shared with you)');
  });

  it('says many folders as many in Russian, whose "one" form also takes 21', async () => {
    await i18n.changeLanguage('ru');
    const place = placesOf([blocked], holding(21), i18n.getFixedT('ru', 'page')).get(space);
    expect(place && readsAs(place.steps)).toMatch(/^Пространство с папками F1, .*F21 \(к ним /);
  });
});
