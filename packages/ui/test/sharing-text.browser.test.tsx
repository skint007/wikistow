import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Trans } from 'react-i18next';
import { afterEach, expect, it } from 'vite-plus/test';
import { useT } from '../src/i18n';
import { Named, Nodes } from '../src/sharing/text';

// Text someone else chose goes into a translated sentence as a component,
// never as a value: Trans reads the text it draws for placeholders and tags
// again, so a value would turn "{{access}}" in a group's name into the access.

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function draw(node: ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  cleanup = () => {
    root.unmount();
    host.remove();
  };
  return host;
}

function ReviewLine({ sources }: { sources: string }) {
  const { t } = useT('sharing');
  return (
    <Trans
      t={t}
      i18nKey="groups.review.access"
      values={{ access: 'Editor' }}
      // As the review draws it, with its warning's tag.
      components={{ warn: <span />, sources: <Nodes nodes={sources} /> }}
    />
  );
}

function Handed({ name }: { name: string }) {
  const { t } = useT('sharing');
  return <Trans t={t} i18nKey="ownerTasks.handed" components={{ name: <Named text={name} /> }} />;
}

it('keeps placeholders in a group name as they are', async () => {
  const host = await draw(<ReviewLine sources="via {{access}} <b>x</b>" />);
  expect(host.textContent).toBe('Editor · via {{access}} <b>x</b>');
});

it('isolates a name in a sentence, showing its controls', async () => {
  const host = await draw(<Handed name={'<b>Eve</b> {{x}} ‮'} />);
  expect(host.innerHTML).toBe(
    '<bdi>&lt;b&gt;Eve&lt;/b&gt; {{x}} [U+202E]</bdi> handed this space to you.',
  );
});
