// A plugin's start makes its writes once a session on the phone (#1469).
// The web's runtime runs a plugin's `activate` once a session, so what it
// writes as it starts (a page made, its settings set) is written once. A
// phone page runs it again in every document that shows the plugin, and
// again in each view's own frame. So only one start of each version in the
// session makes its writes: the first home frame (`home`) to write as it
// starts, as the app decides for the version (`start.writes`); in the
// workshop, the workshop's runtime. Every other start runs, and what it
// writes as it starts is refused (`madeOnce`), without being made: a view's
// frame never asks, as the web never starts a plugin to draw a view.
import { PluginError } from '@wikistow/plugin-sdk';

/** What a plugin's frames ask that changes something: page writes and its settings. */
const WRITES = new Set([
  'pages.create',
  'pages.createFolder',
  'pages.saveDraft',
  'pages.saveDrafts',
  'pages.move',
  'pages.trash',
  'pages.relink',
  'settings.set',
  'settings.update',
]);

/** Whether `call` changes something, as a start makes it once a session. */
export const isWrite = (call: string) => WRITES.has(call);

/** A write this start doesn't make: another start of the version made the session's. */
export const madeOnce = () =>
  new PluginError(
    'unsupported',
    'Its start makes its changes once a session, where it first started, not here',
  );

/** A page or settings call of a frame's, asked of the page (`ask`). */
type Go = () => Promise<unknown>;

/**
 * The page and settings calls of one plugin's frames in this document,
 * its home's and its views', as they start and after. `claim` asks the
 * app, once a home start, as that start first writes, whether it makes
 * those writes, by the start's own number (`ids`). A home start's write it
 * doesn't make is refused, and so is every write a view's frame makes as
 * it starts, which never asks. Once a claim is asked, every page and
 * settings call of the plugin's here, any frame's, goes only once it is
 * answered, so they are sent in the order they were asked: a write a
 * start was waiting to send is never sent after a later one, a view's or
 * a command's. A home that starts again (`restart`) asks for itself, after
 * the claim before.
 */
export function startWrites(claim: (start: string) => Promise<boolean>, ids: () => string) {
  /** The last claim asked, settled once it is answered (never failing), which every later call waits for. */
  let held: Promise<void> | null = null;
  type Start = { id: string; asked: boolean; made: boolean; refused?: unknown };
  /** The home's start now: its number, and its claim's answer once it has one. */
  let home: Start = { id: ids(), asked: false, made: false };
  return {
    /** The home's frame started again: another start, with a claim of its own. */
    restart() {
      home = { id: ids(), asked: false, made: false };
    },
    /** `call`, from the home (`fromHome`) or a view, whose frame was in its `activate` as it came (`starting`). */
    call(call: string, fromHome: boolean, starting: boolean, go: Go): Promise<unknown> {
      const write = starting && isWrite(call);
      if (write && !fromHome) return Promise.reject(madeOnce());
      const start = home;
      if (write && !start.asked) {
        start.asked = true;
        // After the claim before, answered or not.
        held = (held ?? Promise.resolve())
          .then(() => claim(start.id))
          .then(
            (answer) => void (start.made = answer === true),
            (error: unknown) => void (start.refused = error ?? madeOnce()),
          );
      }
      if (!held) return go();
      // Every call waits on the same: they go in the order they came.
      return held.then(() => {
        if (write && start.refused !== undefined) throw start.refused;
        if (write && !start.made) throw madeOnce();
        return go();
      });
    },
  };
}

/** A number for each start of a plugin in this document, and the document's own, so no two in a session share one. */
export function startIds() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const document = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  let next = 0;
  return () => `${document}-${(next += 1)}`;
}
