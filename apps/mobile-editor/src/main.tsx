import { PageEditor } from '@/page/editor/page-editor';
import type { AttachmentAssist, LinkAssist } from '@/page/editor/surface';
import '@wikistow/ui/styles.css';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { listen, send, type Opening } from './bridge';

function Editor({ opening }: { opening: Opening }) {
  const links = useMemo<LinkAssist>(
    () => ({
      pages: opening.pages,
      targets: () => (opening.pages ? new Set(opening.pages.map((page) => page.title)) : null),
      selfId: opening.page.pageId,
      table: new Map(opening.table),
      headings: async () => [],
      ownHeadings: async () => [],
      create: null,
      pick: () => {},
      choose: () => {},
    }),
    [opening],
  );
  const attachments = useMemo<AttachmentAssist>(
    () => ({ list: opening.attachments, url: async () => null }),
    [opening],
  );
  return (
    <PageEditor
      initial={opening.markdown}
      onChange={(markdown) => send({ type: 'changed', markdown })}
      page={opening.page}
      status={null}
      links={links}
      attachments={attachments}
      onFiles={() => {}}
    />
  );
}

function Root() {
  const [opening, setOpening] = useState<Opening | null>(null);
  useEffect(
    () =>
      listen((message) => {
        if (message.type === 'open') setOpening(message.opening);
      }),
    [],
  );
  useEffect(() => send({ type: 'ready' }), []);
  return opening ? <Editor key={opening.page.pageId} opening={opening} /> : null;
}

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
