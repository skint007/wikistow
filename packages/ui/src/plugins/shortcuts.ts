import { keptValue } from '../shell/kept-value';
import { z } from 'zod';
import { i18n } from '../i18n';
import type plugins from '../locales/en/plugins.json';

/** What an app shortcut does, by its key in the `plugins` catalog's `shortcuts.app`. */
type AppShortcut = keyof (typeof plugins)['shortcuts']['app'];

/*
 * Keyboard shortcuts for plugins' commands (#404), which the person gives
 * them in Settings → Installed; a plugin can't choose one. They are kept on
 * this device, as a plugin theme and the palette's recent commands are:
 * which keys are free depends on where the app runs (the desktop app's
 * window keys, a browser's own, which never reach the page), so a key is
 * checked where it is used. A shortcut is named as ProseMirror names keys
 * (`Mod-Alt-s`), as the palette shows them (`PaletteEntry.keys`): `Mod` is
 * Cmd on Apple systems and Ctrl elsewhere, and `Ctrl` is Ctrl beside Cmd.
 */

/** The modifiers a shortcut's name holds, in the order it writes them. */
const MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift'] as const;

/**
 * The keys besides letters, digits and F1–F24 a shortcut can end with, by
 * their place on the keyboard (`KeyboardEvent.code`), which Shift doesn't
 * change. Not `-`, which a name couldn't hold.
 */
const PLACES: Readonly<Record<string, string>> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Backquote: '`',
  Equal: '=',
};

/**
 * `name` with its modifiers in `MODIFIERS`' order, as names are compared.
 * A capital letter, as CodeMirror writes `Alt-A`, is that letter with Shift.
 */
export function normalShortcut(name: string): string {
  const parts = name.split('-');
  let key = parts.pop() ?? '';
  const held = new Set(parts.map((part) => (part === 'Cmd' || part === 'Meta' ? 'Mod' : part)));
  if (/^[A-Z]$/.test(key)) {
    held.add('Shift');
    key = key.toLowerCase();
  }
  return [...MODIFIERS.filter((modifier) => held.has(modifier)), key].join('-');
}

/**
 * The shortcut a key press names, or null for a press no shortcut is: a
 * modifier alone, a key `PLACES` doesn't name, or with the Windows key. A
 * letter goes by the letter typed, as the app's own keys do (Ctrl+K is
 * search wherever K is), else by its place, as when Alt changes what a
 * Mac types; a digit and the rest go by their place.
 */
export function shortcutOf(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'code'> & {
    // Autofill sends keydown events with no key at all.
    key?: string | undefined;
    getModifierState?: (key: string) => boolean;
  },
  apple: boolean,
): string | null {
  if (!apple && event.metaKey) return null;
  // AltGr, which comes as Ctrl and Alt on Windows, types characters such as @.
  if (event.getModifierState?.('AltGraph')) return null;
  const { code } = event;
  const key =
    event.key !== undefined && /^[a-z]$/i.test(event.key)
      ? event.key.toLowerCase()
      : /^Key[A-Z]$/.test(code)
        ? code.slice(3).toLowerCase()
        : /^Digit[0-9]$/.test(code)
          ? code.slice(5)
          : /^F([1-9]|1[0-9]|2[0-4])$/.test(code)
            ? code
            : (PLACES[code] ?? null);
  if (key === null) return null;
  const held = {
    Mod: apple ? event.metaKey : event.ctrlKey,
    Ctrl: apple && event.ctrlKey,
    Alt: event.altKey,
    Shift: event.shiftKey,
  };
  return [...MODIFIERS.filter((modifier) => held[modifier]), key].join('-');
}

/**
 * The app's own keys, which no plugin's command may take, each with what
 * it does there. The editors' come from their keymaps (a test checks them),
 * the desktop app's from its window (`apps/desktop/src/shortcuts.ts`), and
 * a browser's are those it keeps for itself.
 */
export const APP_SHORTCUTS: Readonly<Record<string, AppShortcut>> = Object.fromEntries(
  Object.entries({
    // The app's.
    'Mod-k': 'search',
    'Mod-Shift-p': 'commandPalette',
    F1: 'commandPalette',
    'Mod-Alt-Shift-p': 'safeMode',
    'Ctrl-Alt-Shift-p': 'safeMode',
    'Mod-f': 'findOnPage',
    // The visual editor's formats and headings (`formatting.ts`).
    'Mod-b': 'bold',
    'Mod-i': 'italic',
    'Mod-e': 'code',
    'Mod-Shift-h': 'highlight',
    'Mod-Alt-x': 'strikethrough',
    'Mod-Shift-b': 'quote',
    'Mod-Alt-c': 'codeBlock',
    'Mod-Alt-7': 'numberedList',
    'Mod-Alt-8': 'bulletedList',
    'Mod-Alt-9': 'taskList',
    'Mod-Alt-0': 'text',
    'Mod-Alt-1': 'heading1',
    'Mod-Alt-2': 'heading2',
    'Mod-Alt-3': 'heading3',
    'Mod-Alt-4': 'heading4',
    'Mod-Alt-5': 'heading5',
    'Mod-Alt-6': 'heading6',
    // Editing, in both editors and every text box.
    'Mod-z': 'undo',
    'Mod-y': 'redo',
    'Mod-Shift-z': 'redo',
    'Ctrl-Shift-z': 'redo',
    'Mod-a': 'selectAll',
    'Mod-c': 'copy',
    'Mod-x': 'cut',
    'Mod-v': 'paste',
    'Mod-Shift-v': 'pasteAsPlainText',
    // The source editor's (CodeMirror's keymaps, `cursors.ts`).
    'Mod-d': 'selectTheNextMatch',
    'Mod-u': 'undoTheSelection',
    'Mod-Shift-u': 'redoTheSelection',
    'Alt-u': 'redoTheSelection',
    'Mod-[': 'indentLess',
    'Mod-]': 'indentMore',
    'Mod-/': 'comment',
    'Mod-Alt-\\': 'indent',
    'Mod-Shift-k': 'deleteTheLine',
    'Mod-Shift-\\': 'matchingBracket',
    'Alt-l': 'selectTheLine',
    'Alt-Shift-a': 'blockComment',
    'Alt-Shift-m': 'tabFocusMode',
    'Alt-`': 'completions',
    'Alt-i': 'completions',
    'Ctrl-a': 'lineStart',
    'Ctrl-Shift-a': 'blockComment',
    'Ctrl-b': 'backACharacter',
    'Ctrl-d': 'deleteForward',
    'Ctrl-e': 'lineEnd',
    'Ctrl-f': 'forwardACharacter',
    'Ctrl-h': 'deleteBack',
    'Ctrl-Alt-h': 'deleteAWordBack',
    'Ctrl-k': 'deleteToTheLinesEnd',
    'Ctrl-l': 'selectTheLine',
    'Ctrl-m': 'tabFocusMode',
    'Ctrl-n': 'nextLine',
    'Ctrl-o': 'splitTheLine',
    'Ctrl-p': 'previousLine',
    'Ctrl-t': 'swapCharacters',
    'Ctrl-v': 'pageDown',
    // The desktop app's window.
    'Mod-r': 'reload',
    'Mod-Shift-r': 'reload',
    F5: 'reload',
    'Mod-=': 'zoomIn',
    'Mod-Shift-=': 'zoomIn',
    'Mod-0': 'actualSize',
    F11: 'fullScreen',
    'Mod-Ctrl-f': 'fullScreen',
    'Mod-Shift-i': 'developerTools',
    'Mod-Alt-i': 'developerTools',
    'Mod-Alt-h': 'hideOthers',
    'Mod-Alt-Shift-v': 'pasteAndMatchStyle',
    F12: 'developerTools',
    'Mod-w': 'closeTheWindow',
    'Mod-q': 'quit',
    // A browser's, which never reach the page, and a Mac's.
    'Mod-t': 'newTab',
    'Mod-Shift-t': 'reopenATab',
    'Mod-n': 'newWindow',
    'Mod-Shift-n': 'newPrivateWindow',
    'Mod-Shift-w': 'closeTheWindow',
    'Mod-l': 'theAddressBar',
    'Mod-p': 'print',
    'Mod-s': 'saveThePage',
    'Mod-o': 'openAFile',
    'Mod-g': 'findNext',
    'Mod-Shift-g': 'findPrevious',
    'Mod-h': 'hideOrHistory',
    'Mod-j': 'downloads',
    'Mod-m': 'minimize',
    'Mod-,': 'preferences',
    'Mod-1': 'tab1',
    'Mod-2': 'tab2',
    'Mod-3': 'tab3',
    'Mod-4': 'tab4',
    'Mod-5': 'tab5',
    'Mod-6': 'tab6',
    'Mod-7': 'tab7',
    'Mod-8': 'tab8',
    'Mod-9': 'lastTab',
  } satisfies Record<string, AppShortcut>).map(([name, what]) => [normalShortcut(name), what]),
);

/** A command a shortcut runs: its plugin's ID, and its own. */
export type CommandKey = { pluginId: string; commandId: string };

const commandKey = ({ pluginId, commandId }: CommandKey) => `${pluginId}/${commandId}`;

/**
 * Why `name` can't be a shortcut for `command`, or null if it can. It needs
 * Mod, or a function key, so it never types text: Alt alone types
 * characters on a Mac (⌥S is ß), as AltGr does elsewhere. It mustn't be one
 * of the app's own (`APP_SHORTCUTS`) or another command's in `taken`, named
 * there with its title.
 */
export function shortcutProblem(
  name: string,
  command: CommandKey,
  taken: readonly (CommandKey & { title: string; keys: string })[],
  label: (name: string) => string,
): string | null {
  const said = i18n.getFixedT(null, 'plugins', 'shortcuts');
  const normal = normalShortcut(name);
  const parts = normal.split('-');
  const key = parts.at(-1) ?? '';
  if (!/^F\d+$/.test(key) && !parts.includes('Mod')) {
    // As the person's system names it: Ctrl, or ⌘.
    const mod = label('Mod-x').replace(/\+?X$/, '');
    return said('typesText', { mod });
  }
  const own = APP_SHORTCUTS[normal];
  if (own) return said('appOwn', { keys: label(normal), what: said(`app.${own}`) });
  const other = taken.find(
    (each) => commandKey(each) !== commandKey(command) && normalShortcut(each.keys) === normal,
  );
  if (other) return said('taken', { keys: label(normal), title: other.title });
  return null;
}

const KEPT = 'wikistow.pluginShortcuts';
const Kept = z.record(z.string(), z.string().max(60)).catch({});

// Another tab's changes show here, so every tab runs and refuses the same keys.
const kept = keptValue(KEPT, Kept, {});

/** The shortcuts given to plugins' commands on this device, by `<pluginId>/<commandId>`. */
export const pluginShortcuts = {
  get: kept.get,
  /** The shortcut given to `command`, if any. */
  of: (command: CommandKey): string | null => kept.get()[commandKey(command)] ?? null,
  /**
   * Give `command` the shortcut `name`, or none for null; with `from`, a
   * command that kept it before, which loses it.
   */
  set(command: CommandKey, name: string | null, from?: CommandKey) {
    // What another tab kept meanwhile stays.
    kept.update(
      ({ [commandKey(command)]: _was, [from ? commandKey(from) : '']: _taken, ...rest }) =>
        name === null ? rest : { ...rest, [commandKey(command)]: normalShortcut(name) },
    );
  },
  subscribe: kept.subscribe,
};

export const usePluginShortcuts = kept.use;
