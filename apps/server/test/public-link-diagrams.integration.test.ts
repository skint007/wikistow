import {
  pageOperations as pages,
  publicLinkOperations as links,
  spaceOperations,
  type ClientContext,
} from '@wikistow/client';
import { pageRoutes, publicLinkRoutes } from '@wikistow/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { personWithVault } from './support/content.ts';
import { createTestApp, type TestApp } from './support/harness.ts';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.drop());

// A PNG's signature and a byte: the server stores a copy's files as given.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const draw = async () => ({ png: PNG, width: 40 });
const diagram = (n: number) => `\`\`\`mermaid\ngraph TD; A${n}-->B${n}\n\`\`\``;

/** `ctx`, its copies' stage bodies kept in `staged`. */
function watched(ctx: ClientContext) {
  const staged: { markdown: string; attachments: unknown[] }[] = [];
  const api: ClientContext['api'] = {
    ...ctx.api,
    call: ((route, input) => {
      if ((route as unknown) === publicLinkRoutes.stage) {
        staged.push((input as { body: (typeof staged)[number] }).body);
      }
      return ctx.api.call(route, input as never);
    }) as ClientContext['api']['call'],
  };
  return { ctx: { ...ctx, api } as ClientContext, staged };
}

/** A published page of `markdown` with its link on, by a person of its own. */
async function linked(markdown: string) {
  const owner = await personWithVault(t);
  const spaceId = await spaceOperations.createSpace(owner.ctx, { name: 'Space' });
  const pageId = await pages.createPage(owner.ctx, { spaceId, parentId: null, title: 'Plan' });
  const page = { spaceId, pageId };
  await pages.editDraft(owner.ctx, page, { markdown });
  await pages.publishPage(owner.ctx, page);
  await links.turnOn(owner.ctx, pageId);
  return { owner, page };
}

// #1344: the phone draws a copy's diagrams too, so pages that went up as
// text must still go up with them.
describe('a public copy’s diagrams', () => {
  it('go up as images where the copy fits', async () => {
    const { owner, page } = await linked(`Before.\n\n${diagram(1)}\n`);
    const { ctx, staged } = watched(owner.ctx);
    await links.shareCopy(ctx, page, { drawDiagram: draw });
    expect(staged[0]?.attachments).toHaveLength(1);
    expect(staged[0]?.markdown).toContain('<img src="attachment:');
  });

  it('stay as their source when their images would take the copy past the page’s size', async () => {
    const block = diagram(1);
    // Just under the limit as written: its image's line would take it over.
    const filler = 'x'.repeat(pageRoutes.MAX_MARKDOWN_BYTES - block.length - 20);
    const { owner, page } = await linked(`${filler}\n\n${block}\n`);
    const { ctx, staged } = watched(owner.ctx);
    await links.shareCopy(ctx, page, { drawDiagram: draw });
    expect(staged[0]?.attachments).toHaveLength(0);
    expect(staged[0]?.markdown).toContain('graph TD; A1-->B1');
    expect(staged[0]?.markdown).not.toContain('<img');
  });

  it('stay as their source when there would be more files than a page may list', async () => {
    const blocks = Array.from({ length: pageRoutes.MAX_ATTACHMENTS + 1 }, (_, n) => diagram(n));
    const { owner, page } = await linked(blocks.join('\n\n'));
    const { ctx, staged } = watched(owner.ctx);
    await links.shareCopy(ctx, page, { drawDiagram: draw });
    expect(staged[0]?.attachments).toHaveLength(0);
    expect(staged[0]?.markdown).not.toContain('<img');
  });
});
