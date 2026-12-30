import type { ToEditor } from './bridge';

/** Work the editor has under way that its text doesn't hold yet (`PendingWork`). */
type Work = { pending(): boolean; settled(): Promise<void> };

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * What goes into the editor's text before the app reads it (`read`): what a
 * field being typed in holds, which it says as it is left, and, as
 * `settled` asks, a long paste still being checked (`pastes`), or all work
 * under way, files being added too (`all`, the editor's as it is then).
 *
 * `leaveField` takes the focus away, and says whether a plugin's frame had
 * it. A field of the page has said its edit by then. A frame says its own by
 * a message, which takes the page a turn to hear, so every read waits until
 * that turn has come (`frames`), one asked later too.
 *
 * Otherwise it ends with no wait for a timer or a task: Android freezes a
 * page hidden for five minutes, as an editor in another tab is when the idle
 * lock asks it, and a frozen page runs what the app sends it but no timer or
 * task of its own, so it would never answer (#1749). One that has to wait
 * gives no answer then, which the app takes for not saved.
 */
export async function beforeRead(
  settled: Extract<ToEditor, { type: 'read' }>['settled'],
  {
    leaveField,
    frames,
    pastes,
    all,
  }: {
    leaveField: () => boolean;
    frames: Work & { add(work: Promise<unknown>): void };
    pastes: Work;
    all: () => Partial<Work> | null;
  },
): Promise<void> {
  const leave = () => {
    if (leaveField()) frames.add(turn());
  };
  const work = () => (settled === 'pastes' ? pastes : settled ? all() : null);
  leave();
  for (;;) {
    while (frames.pending()) await frames.settled();
    const now = work();
    if (!now?.pending?.()) return;
    await now.settled?.();
    // A field it left focused says its edit as it loses focus, again after.
    leave();
    await turn();
  }
}
