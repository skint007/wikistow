// A window typing as a closed join's draft goes out of step (#1000). Apart from
// live-participant.integration.test.ts for its time: each test waits for the
// join to be listed as gone.
import { pageOperations as pages } from '@wikistow/client';
import { liveRoutes } from '@wikistow/contracts';
import { describe, expect, it } from 'vite-plus/test';
import { draftOf } from './support/content.ts';
import { body, join, liveOf, type } from './support/live-participant.ts';
import { t, withLiveServer } from './support/live-server.ts';
import { sharedPage } from './support/live.ts';

withLiveServer();

describe('a window typing as a closed join’s draft goes out of step (#1000)', () => {
  /**
   * A survivor and a restorer, one of which types (`typedBy`), saved; the
   * restorer restores the publication, and its window closes without leaving
   * `closesAfter` ms after the save lands, or once it has sent a presence
   * that long after, before its change goes out. With
   * `hearsLate`, the survivor hears that a join went 15 s after the server
   * says so: its joins lapse as early as 15 s after it closed, their latest
   * presence 15 s before that, so even then it hears so only once the
   * restored draft is out of step by the 30 s rule, however late it opened
   * the draft. The survivor types a paragraph a second from 24 s to
   * `typesUntil` s after the save, across the moment the restored draft is
   * out of step by the 30 s rule and the one it hears the restorer's joins
   * went; it stays live, and folds the restore in beside its typing. With
   * `reconnects`, its stream breaks that many seconds after the save, and
   * opens again at once; or, with `untilGone`, it first hears nothing more on
   * it until the server lists the restorer's joins as gone. It types nothing
   * meanwhile.
   */
  async function typesAcross({
    closesAfter,
    closesOnPresence = false,
    typesUntil,
    typedBy = 'restorer',
    hearsLate = true,
    reconnects,
  }: {
    closesAfter: number;
    closesOnPresence?: boolean;
    typesUntil: number;
    typedBy?: 'restorer' | 'survivor';
    hearsLate?: boolean;
    reconnects?: { at: number; untilGone: boolean };
  }) {
    const { owner, lib } = await sharedPage(t);
    const page = lib.beside;
    await pages.publishPage(owner.ctx, page);
    const { publishedHead } = (await pages.loadPage(owner.ctx, page.pageId)).heads;
    if (!publishedHead) throw new Error('not published');
    const published = (await draftOf(owner.ctx, page)).payload.markdown;

    // Once the restore has landed, hears that a join went 15 s after the
    // server says so, as on a slow connection; and hears nothing while
    // `stalled`, a stream that has stopped without breaking.
    let landed = 0;
    let stalled = false;
    const survivor = await join(owner, page, (ports) => {
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: async (url, init) => {
          const response = await send(url, init);
          if (!String(url).includes('/stream?') || !response.body) return response;
          let rest = '';
          const lines = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, out) {
              rest += new TextDecoder().decode(chunk);
              const parts = rest.split('\n');
              rest = parts.pop() ?? '';
              for (const line of parts) {
                if (stalled) continue;
                const bytes = new TextEncoder().encode(`${line}\n`);
                const departs = line.startsWith('{"joins"') && line.includes('"present":false');
                if (!hearsLate || !landed || !departs) {
                  out.enqueue(bytes);
                  continue;
                }
                // Every join it lists, as still present for now, so a join
                // it lists first still counts; as it is, 15 s on.
                out.enqueue(
                  new TextEncoder().encode(
                    `${line.replaceAll('"present":false', '"present":true')}\n`,
                  ),
                );
                setTimeout(() => {
                  try {
                    out.enqueue(bytes);
                  } catch {
                    // The stream closed meanwhile.
                  }
                }, 15_000);
              }
            },
          });
          return new Response(response.body.pipeThrough(lines), {
            status: response.status,
            headers: response.headers,
          });
        },
      };
    });
    // Closes without leaving: listed as gone only once its join lapses,
    // 30 s after its latest presence.
    let presenceAt = 0;
    const restorer = await join(owner, page, (ports) => {
      const send = ports.live?.fetch;
      if (!send) throw new Error('no live fetch');
      ports.live = {
        ...ports.live,
        fetch: (url, init) =>
          String(url).endsWith('/leave')
            ? Promise.reject(new TypeError('closed'))
            : send(url, init),
      };
      const api = ports.ctx.api;
      const call = (async (route, ...args) => {
        const answer = await api.call(route, ...args);
        const [input] = args as unknown as [
          { body?: { messages?: { message: { kind: string } }[] } }?,
        ];
        if (
          (route as unknown) === liveRoutes.sendMessages &&
          input?.body?.messages?.some(({ message }) => message.kind === 'presence')
        ) {
          presenceAt = Date.now();
        }
        return answer;
      }) as typeof api.call;
      ports.ctx = { ...ports.ctx, api: { ...api, call } };
    });
    type(typedBy === 'restorer' ? restorer : survivor, 'Typed.\n');
    for (const one of [survivor, restorer]) {
      await expect.poll(() => body(one), { timeout: 30_000 }).toBe(`${published}Typed.\n`);
    }
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe(`${published}Typed.\n`);
    for (const one of [survivor, restorer]) {
      await expect.poll(() => one.status().saved, { timeout: 30_000 }).toBe(true);
    }
    // A wait: an app opens a new draft head at most every 10 s, which has no
    // signal; past that, the survivor opens the restored draft as it lands.
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    const restored = await restorer.restoreThrough(async (input) => {
      const written = await pages.restorePublished(owner.ctx, page, publishedHead, input);
      landed = Date.now();
      await new Promise((resolve) => setTimeout(resolve, closesAfter));
      // A presence is due every 15 s.
      if (closesOnPresence) {
        await expect
          .poll(() => presenceAt, { timeout: 20_000 })
          .toBeGreaterThan(landed + closesAfter);
      }
      restorer.close();
      return written;
    });
    expect(restored).toBe(true);
    // Waits for the second to come: none of them has a signal.
    const until = (at: number) =>
      new Promise((resolve) => setTimeout(resolve, Math.max(0, landed + at * 1_000 - Date.now())));
    const typed: string[] = [];
    for (let at = 24; at <= typesUntil; at++) {
      await until(at);
      if (reconnects?.at === at) {
        if (reconnects.untilGone) {
          stalled = true;
          // The survivor alone is listed as present.
          await expect
            .poll(
              async () =>
                ((await liveOf(owner, page.pageId)).open?.joins ?? []).filter((one) => one.present)
                  .length,
              { timeout: 30_000 },
            )
            .toBe(1);
        }
        survivor.offline();
        stalled = false;
        continue;
      }
      const line = `\nLine ${at}.\n`;
      type(survivor, line);
      typed.push(line);
      expect(survivor.status().state).toEqual({ kind: 'live' });
    }
    // The restore is in, the survivor's typing beside it, all saved.
    const expected = `${published}${typed.join('')}`;
    await expect.poll(() => body(survivor), { timeout: 30_000 }).toBe(expected);
    await expect
      .poll(async () => (await draftOf(owner.ctx, page)).payload.markdown, { timeout: 30_000 })
      .toBe(expected);
    expect(survivor.status().state).toEqual({ kind: 'live' });
  }

  // Its joins are listed as gone 20 to 35 s after the save, which the
  // survivor hears at 35 to 50 s.
  it('waits for the join to be listed as gone, and folds the draft in', async () => {
    await typesAcross({ closesAfter: 5_000, typesUntil: 52 });
  }, 180_000);

  // Heard from up to 14 s after the save, and listed as gone 29 to 44 s
  // after it, which the survivor hears at 44 to 59 s.
  it('waits for a join heard from just before it closed', async () => {
    await typesAcross({ closesAfter: 14_000, typesUntil: 62 });
  }, 180_000);

  // The restorer closes once it has sent a presence 10 to 25 s after the
  // save, so its joins are listed as gone 40 to 57 s after it. The
  // survivor's stream opens again 33 s after the save, the stop held back,
  // while the restorer is still listed as present: the server sends that
  // presence again, from before it closed, which isn't hearing from it.
  it('waits on across a stream opened again, whose presences are from before', async () => {
    await typesAcross({
      closesAfter: 10_000,
      closesOnPresence: true,
      typesUntil: 60,
      hearsLate: false,
      reconnects: { at: 33, untilGone: false },
    });
  }, 180_000);

  // The restore deletes the survivor's typing beside a change of its own.
  // The restorer closes as above. The survivor hears nothing from 33 s after
  // the save, the stop held back, until the restorer is listed as gone; its
  // stream then opens again: those deletions count as the gone join's only
  // 30 s into the new stream (#995), and the restored draft is folded in then.
  it('folds in after a stream opened again a draft deleting the survivor’s typing', async () => {
    await typesAcross({
      closesAfter: 10_000,
      closesOnPresence: true,
      typesUntil: 100,
      typedBy: 'survivor',
      hearsLate: false,
      reconnects: { at: 33, untilGone: true },
    });
  }, 240_000);
});
