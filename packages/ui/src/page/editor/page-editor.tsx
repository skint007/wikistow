import {
  propertyKeyFor,
  readProperties,
  setProperty,
  splitFrontmatter,
  type pageOperations,
  type PropertyValue,
} from '@wikistow/client';
import { Maximize2, Minimize2, Plus } from 'lucide-react';
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { emptyProperties, joinPage } from '../properties';
import { PropertiesEditor, type PropertyKeys } from '../properties-box';
import type { Findable } from '../find/findable';
import { useFindTarget } from '../find/find-bar';
import { GivenText } from './given-text';
import { holdOf } from './hold';
import { pastedFiles } from './pasted-files';
import type { EditorPlace } from './place';
import { PendingWork } from './pending-work';
import { said } from './said';
import { preloadSourceEditor, SourceEditor } from './source-editor';
import {
  lineBreakOf,
  type EditEnds,
  type EditorSurfaceHandle,
  type EditorSurfaceProps,
  type Stays,
} from './surface';
import { BodyLoading, checkFidelity, VisualEditor } from './visual-editor';
import { fromAnotherTab } from './visual/copy-marks';
import type { Fidelity, Reason } from './visual/fidelity';
import type { TFunction } from 'i18next';
import { useT } from '../../i18n';

/** Source alone, the visual editor alone, or both side by side (split). */
export type EditorMode = 'source' | 'split' | 'visual';

const MODES: readonly EditorMode[] = ['source', 'split', 'visual'];

// What the page editor shows: a mode, or the body as the visual editor's
// check of it runs, alone or beside the source.
type Shown = EditorMode | 'checking' | 'checking-split';

/** The mode the switch shows as picked. */
const picked = (shown: Shown): EditorMode =>
  shown === 'checking' ? 'visual' : shown === 'checking-split' ? 'split' : shown;

type Side = 'source' | 'visual';

/** The editors shown, or that are to be once the visual one's check is done. */
const sidesOf = (shown: Shown): Side[] =>
  picked(shown) === 'split' ? ['source', 'visual'] : [picked(shown) as Side];

/** The end of `text`, just pasted, where typing goes on. */
const endOf = (text: string): EditorPlace => ({
  text,
  selection: { anchor: text.length, head: text.length },
  look: null,
  inSight: true,
});

/** The editor whose text is the page's, `surface`: in split, the visual one. */
const mainOf = (shown: Shown) =>
  shown === 'source' ? 'source' : shown === 'visual' || shown === 'split' ? 'visual' : null;

// Which editor this device opens drafts in. A preference, not page content.
const PREFERENCE = 'wikistow.editor';

export function preferredMode(): EditorMode {
  try {
    const mode = window.localStorage.getItem(PREFERENCE);
    return mode === 'visual' || mode === 'split' ? mode : 'source';
  } catch {
    return 'source';
  }
}

/**
 * What the editor says over the text: why the page stays in source mode
 * (`source`), or in split why the visual side takes no edit (`held`), as
 * text in the source it wouldn't keep whole; an edit the visual editor
 * couldn't write exactly; or, in a live session, that someone gave a block
 * what the visual editor can't read back the same (ADR 0015 decision 3,
 * **What it can't show**), named (`name`) when one other person did.
 */
type Note =
  | { kind: 'source' | 'held'; reason: Reason }
  | { kind: 'unfaithful' }
  | { kind: 'cantShow'; held: boolean; name: string | null }
  /** In split, its own text held for no reason it can say: the check itself failed. */
  | { kind: 'onHold' };

function noteText(t: TFunction<'editor'>, note: Note): string {
  switch (note.kind) {
    case 'source':
    case 'held':
      return t(`fidelity.${note.kind}.${note.reason.why}`, note.reason);
    case 'unfaithful':
      return t('editor.unfaithful');
    case 'onHold':
      return t('editor.held');
    case 'cantShow':
      if (note.name === null)
        return note.held ? t('editor.heldOthers') : t('editor.cantShowOthers');
      return t(note.held ? 'editor.heldBy' : 'editor.cantShowBy', { name: note.name });
  }
}

/** The person on their way from one editor to another. */
type Moving = {
  /** Where they were; null if that couldn't be told, as in an editor still being made. */
  place: EditorPlace | null;
  /** The editor they were in, and whether it stays, as the source does as split opens. */
  side: Side;
  stays: boolean;
  /** The editors still to be shown there. */
  to: Set<Side>;
  /** The one typing goes on in, if they were typing, and what had the focus as they turned. */
  focus: Side | null;
  from: Element | null;
};

const NOT_LOADED: Fidelity = { visual: false, reason: { why: 'notLoaded' } };

// In split, the source's text goes to the visual editor a block at a time
// (`take`), changes this close together going in together, or as close as
// twice as long as the last try took. Text it must
// read whole goes in at most this often, or every twice as long as the
// last whole read took, as checking and reading a long page holds up the
// next key that long (ADR 0015 decision 3).
const TAKE_MS = 100;
const WHOLE_MS = 1_000;
const WHOLE_SHARE = 2;

// Plugins' buttons in the visual editor's toolbar (`editor.toolbar`).
const PLUGIN_BUTTONS = '[data-region="editor.toolbar"]';

// How long the visual editor is busy before that's said. A status hidden as
// it's filled may go unheard, as under a merge whose Save gives the text and
// then closes; and a shorter wait isn't worth hearing about.
const SAY_MS = 200;

// How often text waiting for a word being composed tries again, in case its
// end goes unheard, as a live session's does.
const COMPOSING_MS = 500;

const check = (text: string) => checkFidelity(text).catch(() => NOT_LOADED);

function preferMode(mode: EditorMode) {
  try {
    window.localStorage.setItem(PREFERENCE, mode);
  } catch {
    // Not fatal: drafts open in the source editor.
  }
}

/**
 * The draft's Markdown, itself an editor surface over the whole text: its
 * frontmatter in Properties, split off before either editor sees it and
 * joined back as it was, and its body in the source or the visual editor,
 * or both side by side (split). The visual editor opens only on a body it
 * keeps whole (`checkFidelity`); any other stays in source mode, saying
 * why, as does text given to the visual editor later that it wouldn't keep
 * whole, and an edit it wrote as Markdown that reads otherwise. Text given
 * is checked before the visual editor reads it (`give`). That text has gone
 * to the session, to be saved, as every edit does; the source editor shows
 * the same text, the newest, with the cursor where it was. In split, each
 * side's edits go to the other: the visual editor's as it reports them, the
 * source's once typing pauses and they're checked; text it wouldn't keep
 * whole holds the visual side, saying why, until the source's is one it
 * would. The editor picked last is remembered on this device.
 */
export function PageEditor({
  initial,
  onChange,
  status,
  propertyKeys,
  expand,
  ref,
  ...assist
}: EditorSurfaceProps & {
  /** The page edited, for which its properties' open state is kept too. */
  page: pageOperations.PageRef;
  status: ReactNode;
  /** The keys pages in this page's folder use, which Add property suggests. */
  propertyKeys?: PropertyKeys | undefined;
  /**
   * Whether it's expanded to fill the window (#1764), its frontmatter then
   * left out of sight, and its button to turn that on and off, by what it
   * does next (`label`). None where it can't be, as on the phone, whose
   * screen it fills.
   */
  expand?: { on: boolean; label: string; toggle: () => void } | undefined;
}) {
  const { t } = useT('editor');
  const [first] = useState(() => splitFrontmatter(initial));
  const frontmatter = useRef(first.frontmatter);
  const [properties, setProperties] = useState(first.frontmatter);
  // Whether Properties was just added, to open on a new property's name.
  const [propertiesAdded, setPropertiesAdded] = useState(false);
  const body = useRef(first.body);
  // Text given that no editor shown holds yet, as the visual editor's
  // check of it runs, with what's written there meanwhile: what the page
  // holds until one does.
  const given = useRef<GivenText | null>(null);
  // Whether, in split, the visual editor can't show that text: it takes no
  // edit until there's other text, saying so, and isn't `busy`.
  const stuck = useRef(false);
  // Whether that text is checked, and only waits for what the person writes (`land`).
  const checked = useRef(false);
  // The box the visual editor is in, and what says it's busy (`busy`).
  const visualBox = useRef<HTMLDivElement | null>(null);
  const busyStatus = useRef<HTMLSpanElement | null>(null);
  const saying = useRef<ReturnType<typeof setTimeout> | null>(null);
  const surface = useRef<EditorSurfaceHandle | null>(null);
  // In split, the source editor beside the visual one, `surface`.
  const mirror = useRef<EditorSurfaceHandle | null>(null);
  // The text the source beside it was last told, or told of, outside a live
  // session: what the two last agreed on.
  const agreed = useRef<string | null>(null);
  // The person's place, for the editors shown next (`arrive`), once they're there.
  const moving = useRef<Moving | null>(null);
  const [mode, setShown] = useState<Shown>(() => {
    const preferred = preferredMode();
    return preferred === 'source'
      ? 'source'
      : preferred === 'split'
        ? 'checking-split'
        : 'checking';
  });
  // The mode as last set, for text the session gives before it's shown.
  const modeNow = useRef(mode);
  // In split, the source's text waiting for the visual editor (`syncVisual`),
  // and when it may next read a text whole.
  // Whether that waits to be read whole, then.
  const syncing = useRef<{
    timer: ReturnType<typeof setTimeout>;
    run: () => void;
    whole: boolean;
  } | null>(null);
  const wholeAt = useRef(-Infinity);
  // Whether a whole read, or a take-in checked in the worker, is under way,
  // and the person turned to the visual side meanwhile; each text going in is numbered in
  // turn, and the last shown, so an older one read whole doesn't go in
  // over it.
  const reading = useRef(false);
  const hurried = useRef(false);
  // How long the last try to take text in a block at a time took.
  const tookTake = useRef(0);
  const texts = useRef(0);
  const lastShown = useRef(0);
  // The text the visual editor next made opens on: the one its check passed.
  const visualFrom = useRef<string | null>(null);
  // In a live session's split, whether the visual side takes no edit, as
  // it can't show the shared text (`cantShow`).
  const liveHeld = useRef(false);
  const [hold] = useState(() =>
    holdOf({
      on: () => given.current !== null || liveHeld.current,
      checking: () => (given.current !== null && !checked.current) || liveHeld.current,
      refuses: () => stuck.current || liveHeld.current,
      keeps: (written, from, to) => {
        carry();
        return given.current?.keeps(written, from, to) ?? true;
      },
      // Unless the page has closed.
      lost: (markdown) => here.current && latest.current.addAtEnd(markdown),
    }),
  );
  // Whether the page editor is on the page, and what it does as last drawn.
  const here = useRef(false);
  const latest = useRef({ addAtEnd: (_markdown: string) => {} });
  const holdLive = (on: boolean) => {
    liveHeld.current = on;
    hold.changed();
  };
  // The live session's body as last drawn, for the handle the session calls, made once.
  const liveNow = useRef(assist.live);
  liveNow.current = assist.live;
  // In split, the side the person was in last, where Insert in page puts its code.
  const lastSide = useRef<Side>('visual');
  // Whether they were ever in either editor, so its cursor is where they put it.
  const entered = useRef(false);
  // What Find on page searches: the editor the page's text is in, or in
  // split, the side the person was in last.
  const [findIn, setFindIn] = useState<Findable | null>(null);
  const [refind] = useState(() => () => {
    const side = modeNow.current === 'split' && lastSide.current === 'source' ? mirror : surface;
    setFindIn(side.current?.findable ?? null);
  });
  useFindTarget(findIn);
  const [attach] = useState(() => (handle: EditorSurfaceHandle | null) => {
    surface.current = handle;
    refind();
    if (!handle) return;
    // In split, the source's text still being checked goes in once it is.
    if (modeNow.current !== 'split' || given.current === null) {
      release();
      // An edit the last surface reported as it went, after this one was drawn.
      if (handle.read() !== body.current) handle.replace(body.current);
    } else if (given.current.unshown) given.current.shows(handle.written?.() ?? '');
    arrive();
  });
  const [attachMirror] = useState(() => (handle: EditorSurfaceHandle | null) => {
    mirror.current = handle;
    refind();
    if (handle && handle.read() !== body.current) handle.replace(body.current);
    agreed.current = handle && !liveNow.current ? body.current : null;
    if (handle) arrive();
  });
  /** The editor on `side`, if it's shown and made. */
  const editorOn = (side: Side) =>
    (side === 'source') === (mainOf(modeNow.current) === 'source')
      ? surface.current
      : side === 'source'
        ? mirror.current
        : null;
  /**
   * Note where the person is, for the editors `next` shows to be shown there
   * too: in split, in the side they were in last, or if they were in
   * neither, the one that stays. On their way already, they still are.
   */
  const leave = (next: EditorMode, chosen = false) => {
    const main = mainOf(modeNow.current);
    if (!surface.current || !main) {
      // Turned again by their own choice, what has the focus now is that choice.
      if (chosen && moving.current) moving.current.from = document.activeElement;
      return goTo(next);
    }
    const [first = main] = sidesOf(next);
    const side = modeNow.current === 'split' ? (entered.current ? lastSide.current : first) : main;
    const place = editorOn(side)?.place?.(entered.current) ?? null;
    moving.current = {
      place,
      side,
      stays: sidesOf(next).includes(side),
      to: new Set(),
      focus: entered.current && place?.inSight ? side : null,
      from: document.activeElement,
    };
    goTo(next);
  };
  /** They're on their way to the editors `next` shows, focused in the one they were in, if it's there. */
  const goTo = (next: EditorMode) => {
    const on = moving.current;
    if (!on) return;
    const sides = sidesOf(next);
    on.to = new Set(sides);
    if (on.focus && !sides.includes(on.focus)) on.focus = sides[0] ?? null;
  };
  /**
   * Show the person's place in each editor they're on their way to that's
   * made: first the one they were in, if it stays, as it was, at its new
   * width; then the other, where they are in that one now, as they may have
   * typed on meanwhile. The focus is taken only if they haven't turned
   * elsewhere since.
   */
  const arrive = () => {
    const on = moving.current;
    if (!on) return;
    const free = () => {
      const { activeElement } = document;
      return !activeElement || activeElement === document.body || activeElement === on.from;
    };
    for (const side of [...on.to].toSorted((a, b) => +(b === on.side) - +(a === on.side))) {
      const editor = editorOn(side);
      if (!editor) continue;
      const stayed = on.stays && !on.to.has(on.side) ? editorOn(on.side) : null;
      on.to.delete(side);
      const place = stayed?.place?.(entered.current) ?? on.place;
      const focus = () => on.focus === side && free();
      const kept = on.stays && side === on.side;
      if (place) editor.show?.(kept ? { ...place, selection: null } : place, focus);
      else if (focus()) editor.focus();
    }
    if (on.to.size === 0) moving.current = null;
  };
  /**
   * Show the visual editor as busy (`on`), and say so, as text given to it
   * is checked off the page's thread: it shows older text then (#1317).
   * Only shown: it takes edits meanwhile (`carry`), and with the focus or
   * the pointer taken from it, what the person has open there would end, as
   * a formula half typed.
   */
  const busy = (on: boolean) => {
    if (visualBox.current) visualBox.current.ariaBusy = on ? 'true' : null;
    if (on) {
      saying.current ??= setTimeout(() => {
        if (busyStatus.current) busyStatus.current.textContent = said('editor.pageLoading');
      }, SAY_MS);
      return;
    }
    if (saying.current) clearTimeout(saying.current);
    saying.current = null;
    if (busyStatus.current) busyStatus.current.textContent = '';
  };
  /** Keep `text` for the visual editor until its check lets it have it. */
  const holdFor = (text: string) => {
    const now = given.current;
    // What's written there from now on is carried onto it.
    const shown = visualText() ?? null;
    if (!now) startGiven(text, shown);
    else if (now.text !== text) given.current = now.replaced(text);
    stuck.current = false;
    checked.current = false;
    hold.changed();
  };
  const visualText = () =>
    mainOf(modeNow.current) === 'visual' ? surface.current?.written?.() : undefined;
  // How many edits the person had made in the visual editor as text was given.
  const editsThen = useRef(0);
  /** Whether they've made any since, one that changed no text as Enter included. */
  const writing = () => (surface.current?.edits?.() ?? 0) !== editsThen.current;
  /** Where they are, writing, in the text `held` has for the editor. */
  const staysIn = (held: GivenText | null): Stays =>
    writing() && ((written, place) => held?.placeOf(written, place) ?? null);
  const startGiven = (text: string, shown: string | null) => {
    given.current = new GivenText(text, shown);
    editsThen.current = surface.current?.edits?.() ?? 0;
  };
  /**
   * What the person wrote in the visual editor since text was given to it,
   * put in that text, which the page holds, and in split the source shows
   * (#1602).
   */
  const carry = () => {
    const now = given.current;
    const written = visualText();
    if (!now || written === undefined) return;
    const ends = surface.current?.editedAt?.();
    if (!now.write(written)) return;
    tellSource(now.text, () => (ends?.() ?? []).flatMap((end) => now.placeOf(written, end) ?? []));
    // They're there already, writing: their place is where they left it.
    const on = moving.current;
    if (on?.to.delete('visual') && on.to.size === 0) moving.current = null;
  };
  /** Show `text` in split's source: what the person edited in the visual side, if `ends` says where. */
  const tellSource = (text: string, ends?: EditEnds) => {
    mirror.current?.replace(text, ends);
    agreed.current = text;
  };
  // What waits for a word being composed in the visual editor to be done, or one begun.
  const composed = useRef<{ timer: ReturnType<typeof setTimeout>; go: () => void } | null>(null);
  const onceComposed = (go: () => void) => {
    if (composed.current) clearTimeout(composed.current.timer);
    const run = () => {
      composed.current = null;
      go();
    };
    composed.current = { timer: setTimeout(run, COMPOSING_MS), go: run };
  };
  /**
   * Show the text given, checked, in the visual editor, with what was
   * written there meanwhile, which isn't checked again, as in a live
   * session. False if that has to wait for a word being composed, or for
   * the first in a paragraph just begun.
   */
  const land = (): boolean => {
    carry();
    const now = given.current;
    if (!now) return true;
    // Not given any more as it goes in: what the editor shows is the page's.
    given.current = null;
    if (surface.current?.land?.(now.text, staysIn(now)) === false) {
      given.current = now;
      checked.current = true;
      hold.changed();
      return false;
    }
    release();
    return true;
  };
  /** The visual editor has the text given. */
  const release = () => {
    given.current = null;
    stuck.current = false;
    checked.current = false;
    busy(false);
    hold.changed();
  };
  const setMode = (next: Shown) => {
    // The editor the page reads is going: text given now is for the next,
    // and a visual editor made next holds nothing back yet.
    if (mainOf(next) !== mainOf(modeNow.current)) {
      surface.current = null;
      holdLive(false);
      busy(false);
    }
    if (next !== 'split' && syncing.current) {
      clearTimeout(syncing.current.timer);
      syncing.current = null;
    }
    modeNow.current = next;
    setShown(next);
    refind();
  };
  const [note, setNote] = useState<Note | null>(null);
  const asked = useRef(0);
  // Work either editor has under way that changes the text once it's done
  // (`pending`): a long paste being checked, files being added.
  const [work] = useState(() => new PendingWork());
  const onWork = (doing: Promise<unknown>) => {
    work.add(doing);
    assist.onWork?.(doing);
  };
  const onFiles: EditorSurfaceProps['onFiles'] = (files, place) => {
    const upload = assist.onFiles(files, (markdown) => {
      // In split, what was just typed in the visual side goes in first: the
      // upload ending moves no focus, and the source's text with the link,
      // given to the visual side, would go over it (#1595). In a live session
      // the visual side merges the link with what's typed itself, and before
      // it's bound it holds older text than the session's.
      if (!liveNow.current) takeVisual();
      return place(markdown);
    });
    if (upload instanceof Promise) work.add(upload);
    return upload;
  };
  // An editor still loading takes the body it's shown with when it's made.
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  const bodyNow = () => {
    carry();
    return given.current?.text ?? surface.current?.read() ?? body.current;
  };
  const changed = (text = bodyNow()) => {
    body.current = text;
    // Typed in the source as a visual editor's text is checked, it's the newest.
    if (given.current !== null && given.current.text !== text) holdFor(text);
    onChange(joinPage(frontmatter.current, text));
  };
  /** The page's text now, said if what was carried onto it (`carry`) hasn't been. */
  const sayNow = () => {
    const text = bodyNow();
    if (given.current !== null && text !== body.current) changed(text);
    else body.current = text;
  };
  const setFrontmatter = (block: string | null) => {
    frontmatter.current = block;
    setProperties(block);
  };
  /**
   * One property set, as a plugin block in the visual editor sets it:
   * only its value's characters change, as in Properties, or a line is
   * added, or a block when the page has none.
   */
  const setOneProperty = (key: string, value: PropertyValue) => {
    const block = frontmatter.current;
    const edit = setProperty(
      block,
      propertyKeyFor(block, key),
      value,
      lineBreakOf(block ?? bodyNow()),
    );
    if (!edit.ok) return edit;
    if (edit.frontmatter !== block) {
      setFrontmatter(edit.frontmatter);
      changed();
    }
    return { ok: true } as const;
  };

  /** The page can't be shown in the visual editor, which `next` has: the person's place is for the source. */
  const refused = (next: EditorMode) => {
    const on = moving.current;
    const source = next === 'split' ? mirror.current : null;
    // Beside the check, as split opened, it has been there since: they stay
    // where they are in it now, as it gets the other's room.
    if (on && source)
      moving.current = {
        ...on,
        place: source.place?.(entered.current) ?? null,
        side: 'source',
        stays: true,
        focus: on.focus === 'visual' ? 'source' : null,
      };
    goTo('source');
  };

  /** Show the body in `next`, the visual editor only if it keeps the body whole. */
  const show = async (next: EditorMode, remember: boolean) => {
    const ask = ++asked.current;
    leave(next, remember);
    sayNow();
    if (remember) preferMode(next);
    if (next === 'source') {
      setMode('source');
      setNote(null);
      return;
    }
    // The visual editor holds the body already: only the source beside it
    // comes or goes. Not one holding back text it can't show, which is checked again.
    if (
      mainOf(modeNow.current) === 'visual' &&
      surface.current &&
      given.current === null &&
      !liveHeld.current
    ) {
      setMode(next);
      setNote(null);
      return;
    }
    // The visual editor, if it was there, is made again.
    if (moving.current?.side === 'visual') moving.current.stays = false;
    setMode(next === 'split' ? 'checking-split' : 'checking');
    // Text given meanwhile, pasted or from the session, is checked in turn.
    let checked: string;
    let fidelity: Fidelity;
    do {
      checked = body.current;
      fidelity = await check(checked);
      if (ask !== asked.current) return;
      // In a session others may type on through every check: the visual
      // editor opens on the text checked, and takes the rest in as it comes.
    } while (checked !== body.current && !liveNow.current);
    visualFrom.current = checked;
    // The visual editor made next opens on it, with nothing more to wait for.
    if (fidelity.visual) release();
    else refused(next);
    setMode(fidelity.visual ? next : 'source');
    setNote(fidelity.visual ? null : { kind: 'source', reason: fidelity.reason });
  };

  /**
   * In split, give the visual editor `text`, the source's, after `wait`
   * ms, with any text after it given meanwhile, or at once as the person
   * turns to it (`syncNow`): a block at a time if it can (`take`), else
   * read whole, checked first as `give` does, at most every `WHOLE_MS` or
   * twice as long as the last took, but at once as the person turns to it.
   * Meanwhile what's written in it is carried onto `text` (`carry`). If it
   * wouldn't keep `text` whole, it takes no edit, saying why, until the
   * source's text is one it would, and typing goes on in the source.
   */
  const syncVisual = (text: string, wait: number, now = false) => {
    holdFor(text);
    // Or the person is there already, as when a file they added in the
    // source is in: nothing more says they turned to it.
    if (now || visualBox.current?.contains(document.activeElement)) busy(true);
    // Already on its way, it takes the newest text when it goes; but one
    // waiting to be read whole tries a block at a time first, again.
    const waiting = syncing.current;
    if (waiting && wait > 0 && !waiting.whole) return;
    if (waiting) clearTimeout(waiting.timer);
    const ask = asked.current;
    const settle = () => {
      setNote(null);
      arrive();
    };
    // Whatever was given since, once what's under way is done; or what's
    // waiting, if what was under way was for an earlier split.
    const onward = (held: GivenText | null) => {
      const hurry = hurried.current;
      hurried.current = false;
      if (given.current !== null && given.current !== held)
        syncVisual(given.current.text, 0, hurry);
    };
    const stale = () => {
      if (modeNow.current === 'split') onward(null);
      else hurried.current = false;
    };
    const run = (now: boolean) => {
      syncing.current = null;
      const held = given.current;
      if (held === null || ask !== asked.current) return;
      // One text at a time, a whole read or one checked in the worker: the
      // one under way goes on to the newest, at once if the person turned to
      // it meanwhile.
      if (reading.current) {
        hurried.current ||= now;
        return;
      }
      const trying = performance.now();
      const text = bodyNow();
      const taking = surface.current?.take?.(text, staysIn(held)) ?? false;
      const taken = (mine: number) => {
        tookTake.current = performance.now() - trying;
        lastShown.current = mine;
        if (given.current !== held) return given.current?.shows(text);
        release();
        settle();
      };
      if (taking === true) return taken(++texts.current);
      if (taking === 'composing') return waits();
      if (taking !== false) {
        const mine = ++texts.current;
        reading.current = true;
        void taking
          .catch(() => false)
          .then((took) => {
            reading.current = false;
            if (ask !== asked.current) return stale();
            if (took === 'composing') return waits();
            // The newest, read whole, as soon as its pace allows.
            if (!took) {
              const hurry = hurried.current || now;
              hurried.current = false;
              return given.current === null ? undefined : whole(given.current, hurry);
            }
            if (lastShown.current < mine) taken(mine);
            onward(held);
          });
        return;
      }
      tookTake.current = performance.now() - trying;
      whole(held, now);
    };
    // Tried again once the word being composed is done, by block first.
    const waits = () =>
      onceComposed(() => {
        if (given.current !== null && ask === asked.current && !syncing.current) run(true);
      });
    // The text `held`, read whole, checked first, paced.
    const whole = (held: GivenText, now: boolean) => {
      const due = wholeAt.current - performance.now();
      if (!now && due > 0) {
        if (syncing.current) clearTimeout(syncing.current.timer);
        syncing.current = {
          timer: setTimeout(() => run(false), due),
          run: () => run(true),
          whole: true,
        };
        return;
      }
      const started = performance.now();
      const mine = ++texts.current;
      reading.current = true;
      wholeAt.current = started + WHOLE_MS;
      const text = bodyNow();
      const shown = visualText();
      void check(text).then((fidelity) => {
        reading.current = false;
        if (ask !== asked.current) return stale();
        const took = performance.now() - started;
        wholeAt.current = started + Math.max(WHOLE_MS, WHOLE_SHARE * took);
        const newest = given.current === held;
        // Text given since goes in after it, if it's still to; one that went
        // in meanwhile is newer.
        if (lastShown.current < mine) {
          if (fidelity.visual && newest) {
            // Not yet made, it takes the page's text when it is. Checked, it
            // only waits for a word being composed.
            const lands = () => {
              if (given.current !== held || ask !== asked.current) return;
              if (!land()) return onceComposed(lands);
              lastShown.current = mine;
              settle();
            };
            lands();
          } else if (fidelity.visual) {
            // Not over what was written there since, which only the newest has.
            if (visualText() === shown && surface.current?.land?.(text, staysIn(null)) !== false) {
              lastShown.current = mine;
              given.current?.shows(text);
            }
          } else if (newest) {
            sayNow();
            stuck.current = true;
            hold.changed();
            busy(false);
            setNote({ kind: 'held', reason: fidelity.reason });
            goTo('source');
            arrive();
          }
        }
        onward(held);
      });
    };
    syncing.current = {
      timer: setTimeout(() => run(now), wait),
      run: () => run(true),
      whole: false,
    };
  };

  /**
   * In split, the source's text waiting for the visual editor, given now, as
   * the person turns to it. It's `busy` until it has it.
   */
  const syncNow = () => {
    const waiting = syncing.current;
    if (waiting) {
      clearTimeout(waiting.timer);
      waiting.run();
    } else hurried.current ||= reading.current;
    if (given.current !== null && !stuck.current) busy(true);
  };

  /**
   * In split, the visual editor's last edit, not yet reported, taken now
   * as the person turns to the source, so typing there starts from it, or
   * as files added are about to go in.
   */
  const takeVisual = () => {
    if (modeNow.current !== 'split') return;
    if (given.current !== null) return sayNow();
    const text = surface.current?.read();
    if (text === undefined) return;
    if (text !== body.current) changed(text);
    // The page may have it already and the source not, as once a property is
    // set. A live session's source has the shared text, never behind it.
    else if (liveNow.current) return;
    tellSource(text, surface.current?.editedAt?.());
  };

  /**
   * Show `text`, given from outside the editor: the session's, or pasted
   * into an empty page. The visual editor reads what it's given at once,
   * on the page's thread, which text its check keeps out could hold up for
   * seconds, so it's given only text that passed. Meanwhile the page holds
   * `text`: shown at once while it's checked if `atOnce`, or if the visual
   * editor isn't there yet, as when turning to it; else the visual editor
   * shows what it had (`busy`), and what's written there meanwhile, a long
   * paste or files uploaded included, is carried onto `text` (`carry`).
   */
  const give = (text: string, atOnce: boolean) => {
    // As the frontmatter alone changes, or a live session's binding put it in already.
    if (text === bodyNow()) {
      body.current = text;
      return;
    }
    body.current = text;
    if (given.current !== null) holdFor(text);
    tellSource(text);
    // In a live session, the visual editor takes `body` itself, by block
    // (ADR 0015 decision 3); once it's left, text given is checked as ever.
    const live = liveNow.current;
    if (
      live &&
      live.active?.() !== false &&
      surface.current &&
      (modeNow.current === 'visual' || modeNow.current === 'split')
    ) {
      release();
      return surface.current.replace(text);
    }
    // At once, as text typed in the source isn't, which is paced.
    if (modeNow.current === 'split') return syncVisual(text, 0, true);
    if (modeNow.current !== 'visual') {
      // In source mode, or while the check runs, which checks it next.
      if (surface.current) surface.current.replace(text);
      else redraw();
      return;
    }
    holdFor(text);
    if (atOnce || !surface.current) return void show('visual', false);
    const ask = asked.current;
    const held = given.current;
    const mine = () => given.current === held && ask === asked.current;
    const lands = () => {
      if (mine() && !land()) onceComposed(lands);
    };
    const whole = () =>
      void check(bodyNow()).then((fidelity) => {
        if (!mine()) return;
        if (fidelity.visual) return lands();
        sayNow();
        asked.current++;
        toSource(!!document.activeElement?.closest('#page-visual'));
        setMode('source');
        setNote({ kind: 'source', reason: fidelity.reason });
      });
    // A block at a time if it can be; else checked whole first.
    const tries = () => {
      if (!mine()) return;
      const taking = surface.current?.take?.(bodyNow(), staysIn(given.current)) ?? false;
      if (taking === true) return release();
      busy(true);
      if (taking === false) return whole();
      if (taking === 'composing') return onceComposed(tries);
      void taking
        .catch(() => false)
        .then((taken) => {
          if (!mine()) return;
          if (taken === true) release();
          else if (taken === 'composing') onceComposed(tries);
          else whole();
        });
    };
    tries();
  };

  /** The page turns to source mode by itself: at the same place, focused if they were `typing`. */
  const toSource = (typing: boolean) => {
    leave('source');
    if (moving.current) moving.current.focus = typing ? 'source' : null;
  };

  /**
   * An edit the visual editor wrote as Markdown that reads otherwise: the
   * page's text now, typed since included, shown in the source editor at
   * once, saying so, before another key goes to the visual one.
   */
  const unfaithful = () => {
    if (modeNow.current !== 'visual' && modeNow.current !== 'split') return;
    asked.current++;
    sayNow();
    const typing = !!document.activeElement?.closest('#page-visual');
    toSource(typing);
    flushSync(() => {
      setMode('source');
      setNote({ kind: 'unfaithful' });
    });
  };

  /**
   * The editor where the cursor is: the one the person was in last (in
   * split, either side). Null while neither takes edits, as the visual
   * editor can't show the page's text.
   */
  const atCursor = () => {
    const source = modeNow.current === 'split' && (lastSide.current === 'source' || hold.refuses());
    return source ? mirror.current : hold.refuses() ? null : surface.current;
  };

  /** `markdown` on a line of its own at the body's end, for when no editor takes it at the cursor. */
  const addAtEnd = (markdown: string) => {
    const text = bodyNow();
    const lineBreak = lineBreakOf(frontmatter.current ?? text);
    const next = `${text}${text === '' || text.endsWith('\n') ? '' : lineBreak}${markdown}${lineBreak}`;
    give(next, false);
    changed(next);
  };
  latest.current.addAtEnd = addAtEnd;

  /**
   * Put inline code, a property reference, where the cursor is, and turn
   * to it; while no editor takes edits, at the body's end.
   */
  const insertCode = (code: string) => {
    const target = atCursor();
    if (target?.insertCode) target.insertCode(code);
    else addAtEnd(`\`${code}\``);
  };

  /**
   * In a live session, the visual editor can't show the shared text, which
   * `by` changed last: in the visual editor alone, the page turns to source
   * mode, saying who, as for an edit it couldn't write; in split, its side
   * takes no edit, saying so, until the text is one it can show.
   */
  const cantShow = (by: readonly (string | null)[], reason: Reason | null) => {
    // Named only when one other person changed it since it could show it.
    const others = by.filter((id): id is string => id !== null);
    const own = others.length === 0;
    const name =
      others.length === 1 && by.length === 1
        ? (liveNow.current?.nameOf?.(others[0] ?? '') ?? t('editor.someone'))
        : null;
    // Its own text with no reason (the check failed): only split says it's held.
    const said = (held: boolean): Note | null =>
      !own
        ? { kind: 'cantShow', held, name }
        : reason
          ? { kind: held ? 'held' : 'source', reason }
          : held
            ? { kind: 'onHold' }
            : null;
    if (modeNow.current === 'split') {
      holdLive(true);
      return setNote(said(true));
    }
    if (modeNow.current !== 'visual') return;
    asked.current++;
    body.current = bodyNow();
    const typing = !!document.activeElement?.closest('#page-visual');
    toSource(typing);
    setMode('source');
    setNote(said(false));
  };
  const canShow = () => {
    if (!liveHeld.current) return;
    holdLive(false);
    if (modeNow.current === 'split') setNote(null);
  };
  // In a session, split's visual side takes the shared text from its
  // binding: the source's text waiting for it is the binding's to take. Out
  // of one, the split takes the source's text as it did.
  useEffect(() => {
    // Told of each change there by the shared text, not here. Once it's
    // left, what both sides show, if that's the same.
    const shows = !assist.live && given.current === null ? visualText() : undefined;
    agreed.current = shows !== undefined && shows === mirror.current?.read() ? shows : null;
    holdLive(false);
    const shown = modeNow.current;
    if (!assist.live || (shown !== 'split' && shown !== 'visual')) return;
    if (syncing.current) clearTimeout(syncing.current.timer);
    syncing.current = null;
    if (given.current !== null) {
      release();
      // Nor does the end of a paste that was waiting to go in with it.
      moving.current = null;
      if (shown === 'split') setNote(null);
    }
  }, [assist.live]);

  // An editor that stays, as split opens or closes, is as wide as it's to be now.
  useLayoutEffect(() => {
    if (mode !== 'checking' && mode !== 'checking-split') arrive();
  }, [mode]);

  // The source editor too, which an edit the visual editor can't write turns to.
  useEffect(() => {
    if (mode === 'visual') preloadSourceEditor();
  }, [mode]);

  // A draft opened where the visual editor was picked last.
  const opening = useRef(mode === 'checking' || mode === 'checking-split');
  useEffect(() => {
    if (!opening.current) return;
    opening.current = false;
    void show(picked(mode), false);
  });

  // The source's text still waiting goes nowhere once the editor has gone.
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      if (syncing.current) clearTimeout(syncing.current.timer);
      if (composed.current) clearTimeout(composed.current.timer);
    };
  }, []);

  const visualPassages = () => (given.current === null ? surface.current?.passages : undefined);

  useImperativeHandle(
    ref,
    () => ({
      read: () => joinPage(frontmatter.current, bodyNow()),
      parts: () => ({ frontmatter: frontmatter.current, body: bodyNow() }),
      replaceParts(parts) {
        if (parts.frontmatter !== frontmatter.current) setFrontmatter(parts.frontmatter);
        give(parts.body, false);
      },
      replace(markdown) {
        const split = splitFrontmatter(markdown);
        if (split.frontmatter !== frontmatter.current) setFrontmatter(split.frontmatter);
        give(split.body, false);
      },
      focus: () => surface.current?.focus(),
      // Either editor's, split mode's two included. The page's own checks of
      // text given aren't counted: the page holds that text already (`bodyNow`).
      keepPlace(change) {
        const kept = (['source', 'visual'] as const).flatMap((side) => {
          const place = editorOn(side)?.place?.(entered.current);
          return place ? [{ side, place: { ...place, selection: null } }] : [];
        });
        change();
        for (const { side, place } of kept) editorOn(side)?.show?.(place, () => false);
      },
      pending: () => work.pending(),
      settled: () => work.settled(),
      // Either editor shown, split mode's two included.
      behind: () => (surface.current?.behind?.() ?? false) || (mirror.current?.behind?.() ?? false),
      selection: () => atCursor()?.selection?.() ?? '',
      // The visual editor's, in either mode it shows in; none in the source
      // editor, nor while the visual editor holds text older than the page's.
      passages: {
        root: () => visualPassages()?.root() ?? null,
        quote: () => visualPassages()?.quote() ?? null,
        find: (quote) => visualPassages()?.find(quote),
        show: (quote) => visualPassages()?.show(quote) ?? false,
      },
      // A plugin's text, at the cursor as a paste goes, or at the body's end.
      insert(markdown) {
        const target = atCursor();
        if (target?.insert) target.insert(markdown);
        else addAtEnd(markdown);
      },
    }),
    [],
  );

  // Text pasted into an empty page: frontmatter at its start fills
  // Properties, and in the visual editor, a body it can't keep whole opens
  // in the source editor instead. Rich text whose text is Markdown another
  // of this browser's WikiStow tabs copied is that text.
  const pasteIntoEmpty = (event: ClipboardEvent) => {
    const data = event.clipboardData;
    const text = data.getData('text/plain');
    if (frontmatter.current !== null || bodyNow() !== '' || pastedFiles(data).length > 0) return;
    const split = splitFrontmatter(text);
    const html = data.getData('text/html') !== '' && !fromAnotherTab(data);
    const visual =
      mode === 'visual' ||
      (mode === 'split' &&
        event.target instanceof Element &&
        !!event.target.closest('#page-visual'));
    if (!text || (split.frontmatter === null && (!visual || html))) return;
    event.preventDefault();
    event.stopPropagation();
    if (split.frontmatter !== null) {
      setFrontmatter(split.frontmatter);
      // In Properties, which an expanded editor leaves out: back, for it to be seen.
      if (expand?.on) expand.toggle();
    }
    const typing = !!document.activeElement?.closest('#page-visual');
    // As it is, at once: the visual editor gives back text it was given unchanged.
    give(split.body, true);
    changed(split.body);
    // Typing goes on at its end, in whichever editor it ends up in.
    // It has it already in a live session, where its binding takes it in.
    if (split.body && typing && (given.current !== null || !surface.current))
      moving.current = {
        place: endOf(split.body),
        side: 'visual',
        stays: false,
        to: new Set(['visual']),
        focus: 'visual',
        from: document.activeElement,
      };
  };

  const lineBreak = lineBreakOf(frontmatter.current ?? '');
  const propertyData = useMemo(() => {
    const read = readProperties(properties);
    return read.ok ? read.properties : null;
  }, [properties]);
  const surfaceProps: EditorSurfaceProps = {
    ...assist,
    // Both editors edit a live session's text as it's typed (ADR 0015 decision 3).
    live: assist.live ?? null,
    ref: attach,
    initial: body.current,
    onChange: (text) => {
      // While text it's to be given is checked, that has what it reports
      // too. Said even if it's the same, as an edit undone leaves it: the
      // page counts as unsaved from the edit (`onEditing`) until it's heard.
      if (given.current !== null) return changed();
      changed(text);
      tellSource(text, surface.current?.editedAt?.());
    },
    onFiles: (files, place) => onFiles(files, (markdown) => !hold.refuses() && place(markdown)),
    onWork,
    lineBreak,
    properties: propertyData,
    setProperty: setOneProperty,
  };
  // The source beside the visual editor: its edits go there once typing
  // pauses; in a live session, both are bound to the shared text, and each
  // takes the other's changes as it takes anyone's. Plugins' buttons and
  // Comment are in the visual editor's toolbar only.
  const { toolbar: _toolbar, onComment: _onComment, ...mirrored } = assist;
  const mirrorProps: EditorSurfaceProps = {
    ...mirrored,
    live: assist.live ?? null,
    ref: attachMirror,
    initial: body.current,
    onFiles,
    onWork,
    onChange: (text) => {
      const was = liveNow.current ? null : agreed.current;
      agreed.current = liveNow.current ? null : text;
      // What the visual side has that the source hasn't, not reported yet, as
      // a long paste just in, is carried onto it (#1308).
      if (was !== null && given.current === null && modeNow.current === 'split' && surface.current)
        startGiven(text, was);
      changed(text);
      // In a live session the shared text carries it across, but not once
      // the session takes no more of the person's changes, just before
      // it's left: then, as outside one, so the draft reads it here too.
      const shared = assist.live && assist.live.active?.() !== false;
      // With what was written in the visual side, if that was carried onto it just now.
      if (modeNow.current === 'split' && !shared)
        syncVisual(given.current?.text ?? text, Math.max(TAKE_MS, WHOLE_SHARE * tookTake.current));
    },
    lineBreak,
    properties: propertyData,
  };
  const chosen = picked(mode);
  const checking = mode === 'checking' || mode === 'checking-split';

  return (
    <div className="flex flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        {status}
        {/* On two rows where one has no room, the switch and Expand kept together. */}
        <div className={cn('flex flex-wrap items-center justify-end gap-2', expand && 'ml-auto')}>
          {properties === null && !expand?.on && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setFrontmatter(emptyProperties(lineBreakOf(body.current)));
                setPropertiesAdded(true);
                changed();
              }}
            >
              <Plus className="size-4" strokeWidth={1.75} />
              {t('editor.addProperties')}
            </Button>
          )}
          <div className="flex items-center gap-2">
            <div
              role="group"
              aria-label={t('editor.label')}
              className="inline-flex rounded-control border border-input p-0.5"
            >
              {MODES.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={choice === chosen}
                  // Not `disabled`, which would drop the focus while it checks.
                  aria-disabled={checking}
                  onClick={() => {
                    if (choice !== chosen && !checking) void show(choice, true);
                  }}
                  className={cn(
                    'rounded-row px-2.5 py-1 font-bold text-muted-foreground not-aria-disabled:hover:tint not-aria-disabled:hover:text-foreground not-aria-disabled:active:tint-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-disabled:cursor-wait',
                    choice === chosen && 'bg-muted text-foreground',
                  )}
                >
                  {t(`editor.modes.${choice}`)}
                </button>
              ))}
            </div>
            {expand && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={expand.label}
                data-hint={expand.label}
                onClick={expand.toggle}
              >
                {expand.on ? <Minimize2 strokeWidth={1.75} /> : <Maximize2 strokeWidth={1.75} />}
              </Button>
            )}
          </div>
        </div>
      </div>
      <div role="status">
        {note && <p className="rounded-control bg-muted px-3 py-2 text-sm">{noteText(t, note)}</p>}
      </div>
      <span ref={busyStatus} role="status" className="sr-only" />
      {properties !== null && (
        <div className={cn(expand?.on && 'hidden')}>
          <PropertiesEditor
            frontmatter={properties}
            adding={propertiesAdded}
            page={assist.page}
            scope={{
              spaceId: assist.page.spaceId,
              selfId: assist.links.selfId,
              pages: assist.links.pages,
              links: assist.links.table,
              editor: true,
              moved: assist.links.moved,
            }}
            onChange={(block) => {
              setFrontmatter(block);
              changed();
            }}
            onRemove={() => {
              setFrontmatter(null);
              setPropertiesAdded(false);
              changed();
            }}
            onInsert={insertCode}
            propertyKeys={propertyKeys}
          />
        </div>
      )}
      {/* The editor fills the space the page leaves it, at least two fifths of
          the window (all of it, less the top bar, on phones), and scrolls
          within it, so a long page doesn't stretch the page around it. In
          split, the source is on the left and the visual editor on the
          right, or where the card is narrow, above it, each half as tall.
          Expanded, it has what the window leaves it, however little. */}
      <div
        onPasteCapture={pasteIntoEmpty}
        className={cn(
          'relative flex-1',
          expand?.on
            ? 'min-h-48'
            : 'min-h-[max(16rem,40svh)] max-[899px]:min-h-[calc(100svh-5rem-var(--titlebar-height))]',
          chosen === 'split' &&
            !expand?.on &&
            '@max-[799px]:min-h-[calc(100svh-5rem-var(--titlebar-height))]',
        )}
      >
        <div
          className={cn(
            'absolute inset-0 grid gap-4',
            chosen === 'split' && 'grid-rows-2 @min-[800px]:grid-cols-2 @min-[800px]:grid-rows-1',
          )}
        >
          {mode !== 'visual' && mode !== 'checking' && (
            <div
              key="source"
              className="min-h-0 min-w-0"
              onFocusCapture={() => {
                lastSide.current = 'source';
                entered.current = true;
                takeVisual();
                refind();
              }}
            >
              <SourceEditor {...(mode === 'source' ? surfaceProps : mirrorProps)} />
            </div>
          )}
          {mode !== 'source' && (
            <div
              key="visual"
              ref={visualBox}
              // Once the editor has taken the word in.
              onCompositionEnd={() => setTimeout(() => composed.current?.go(), 0)}
              // As the pointer comes, before a click, so a key typed there isn't left out.
              onPointerEnter={syncNow}
              onFocusCapture={(event) => {
                // A plugin's button in its toolbar works where the person was.
                if (event.target instanceof Element && event.target.closest(PLUGIN_BUTTONS)) return;
                lastSide.current = 'visual';
                entered.current = true;
                syncNow();
                refind();
              }}
              className={cn(
                'min-h-0 min-w-0 aria-busy:opacity-60',
                mode === 'split' && note && 'opacity-60',
              )}
            >
              {checking ? (
                <BodyLoading text={body.current} />
              ) : (
                <VisualEditor
                  {...surfaceProps}
                  initial={
                    assist.live && visualFrom.current !== null ? visualFrom.current : body.current
                  }
                  onUnfaithful={unfaithful}
                  hold={hold}
                  onCantShow={cantShow}
                  onCanShow={canShow}
                  // Not over the source side's typing on its way to it, made
                  // once the session took no more: that's newer, and the page's.
                  onBehind={(text) => given.current === null && give(text, false)}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
