import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Trans } from 'react-i18next';
import { afterEach, expect, it } from 'vite-plus/test';
import { i18n } from '../src/i18n';
import { Named } from '../src/page/named';

const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) unmount();
});

function draw(element: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  roots.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  return host;
}

it('draws a name in a translated sentence, an empty one too', () => {
  const t = i18n.getFixedT('en', 'page');
  const named = draw(
    <Trans t={t} i18nKey="delete.title" components={{ name: <Named text="Soup" /> }} />,
  );
  expect(named.textContent).toBe('Delete “Soup”?');
  expect(named.querySelector('bdi')?.textContent).toBe('Soup');
  // An empty name, as history's publisher can be, draws nothing rather than failing.
  const empty = draw(
    <Trans t={t} i18nKey="delete.title" components={{ name: <Named text="" /> }} />,
  );
  expect(empty.textContent).toBe('Delete “”?');
});
