import { i18n } from '../../i18n';

/**
 * The `editor` namespace's text in the language shown now, for code with
 * no component to redraw it: DOM an editor builds itself, a session's
 * messages, a dialog's question. Read as it's drawn, never kept from
 * module load.
 */
export const said = i18n.getFixedT(null, 'editor');
