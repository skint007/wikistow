// A live test file's server, and its participants, closed at its end. Shared
// by the files the longest live tests are split over: a file's tests run one
// after another, so the longest file sets how long CI's integration job takes.
import type { LiveParticipant } from '@wikistow/client/live';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { listenForTreeChanges } from '@wikistow/server';
import { afterAll, beforeAll } from 'vite-plus/test';
import { createTestApp, type TestApp } from './harness.ts';

export type Page = { spaceId: SpaceId; pageId: PageId };

/** The file's app, once `withLiveServer` has started it. */
export let t: TestApp;

/** Every participant a test joined, closed after the file's last test. */
export const open: LiveParticipant[] = [];

/** Starts the file's app and what tells it of live messages; each file calls it once. */
export function withLiveServer() {
  let listening: Awaited<ReturnType<typeof listenForTreeChanges>>;
  beforeAll(async () => {
    t = await createTestApp();
    listening = await listenForTreeChanges(t.config.databaseUrl, () => {}, {
      onLive: (payload) => t.live.notified(payload),
    });
  });
  afterAll(async () => {
    for (const participant of open) participant.close();
    await listening.close();
    await t.drop();
  });
}
