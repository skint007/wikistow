import type { ToEditor } from './bridge';

/** Work the editor has under way that its text doesn't hold yet (`PendingWork`). */
type Work = { pending(): boolean; settled(): Promise<void> };

/**
 * What goes into the editor's text before the app reads it (`read`): what a
 * field being typed in holds, which it says as it is left (`leaveField`),
 * and, as `settled` asks, a long paste still being checked (`pastes`), or
 * all work under way, files being added too (`all`, the editor's as it is
 * then).
 *
 * With none under way it ends with no wait for a timer or a task: Android
 * freezes a page hidden for five minutes, as an editor in another tab is
 * when the idle lock asks it, and a frozen page runs what the app sends it
 * but no timer or task of its own, so it would never answer (#1749).
 */
export async function beforeRead(
  settled: Extract<ToEditor, { type: 'read' }>['settled'],
  {
    leaveField,
    pastes,
    all,
  }: { leaveField: () => void; pastes: Work; all: () => Partial<Work> | null },
): Promise<void> {
  leaveField();
  if (!settled) return;
  const work = () => (settled === 'pastes' ? pastes : all());
  for (let now = work(); now?.pending?.(); now = work()) {
    await now.settled?.();
    // A field it left focused says its edit as it loses focus, again after.
    leaveField();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
