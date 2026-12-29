import { afterEach, describe, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import { changeText } from '../src/page/change-text';

describe('changeText', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says a change while reading as before, in English', () => {
    const t = i18n.getFixedT('en', 'page');
    expect(changeText(t, { ticked: 3, unticked: 1, properties: ['servings'] })).toBe(
      'Checked 3, unchecked 1, changed servings',
    );
    expect(changeText(t, { ticked: 0, unticked: 0, properties: ['a', 'b', 'c', 'd', 'e'] })).toBe(
      'Changed a, b, c and 2 more',
    );
    expect(changeText(t, { ticked: 0, unticked: 0, properties: [] })).toBe('Changed while reading');
  });

  it('keeps a property name as written where a language puts it first', async () => {
    await i18n.changeLanguage('ja');
    const t = i18n.getFixedT('ja', 'page');
    expect(changeText(t, { ticked: 0, unticked: 0, properties: ['servings'] })).toBe(
      'servingsを変更',
    );
  });
});
