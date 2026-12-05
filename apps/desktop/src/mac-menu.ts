// The menu bar on a Mac, where an app is expected to have one, and where
// Cmd+C, V, X, Z and A only work in text fields through an Edit menu with
// those roles. Linux and Windows have none: the titlebar's Window menu does
// what View does here. Main answers the View and Window keys before the
// page (shortcuts.ts); the menu shows them, and does them when clicked.
// Find… is the page's own (Cmd+F reaches the page first): clicked, main
// tells the page to open Find on page.
import type { WindowAction } from '@wikistow/contracts';
import type { MenuItemConstructorOptions } from 'electron';
import { ENGLISH, type Words } from './words.ts';

/** What a Mac's menu does beyond the window: quit, or open Find on page. */
export type MenuAction = WindowAction | 'quit' | 'find';

/**
 * The WikiStow, Edit, View and Window menus, each item doing `act` with its
 * action, with `words` for the items that aren't the system's roles.
 */
export function macMenu(
  act: (action: MenuAction) => void,
  { menu: words }: Words = ENGLISH,
): MenuItemConstructorOptions[] {
  const item = (label: string, action: MenuAction, accelerator: string) => ({
    label,
    accelerator,
    click: () => act(action),
  });
  return [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        // Through main's own quit, which closes the window first.
        item(words.quit, 'quit', 'Cmd+Q'),
      ],
    },
    // The roles of Electron's own Edit menu on a Mac, with Find… added.
    {
      label: words.edit,
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
        { type: 'separator' },
        item(words.find, 'find', 'Cmd+F'),
        { type: 'separator' },
        { label: words.speech, submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
      ],
    },
    {
      label: words.view,
      submenu: [
        item(words.reload, 'reload', 'Cmd+R'),
        { type: 'separator' },
        item(words.zoomIn, 'zoom-in', 'Cmd+='),
        item(words.zoomOut, 'zoom-out', 'Cmd+-'),
        item(words.actualSize, 'zoom-reset', 'Cmd+0'),
        { type: 'separator' },
        item(words.fullScreen, 'toggle-full-screen', 'Ctrl+Cmd+F'),
        { type: 'separator' },
        item(words.developerTools, 'toggle-developer-tools', 'Alt+Cmd+I'),
      ],
    },
    {
      role: 'windowMenu',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        item(words.closeWindow, 'close', 'Cmd+W'),
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ];
}
