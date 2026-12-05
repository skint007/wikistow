import { i18n } from '../i18n';

/**
 * The `shell` catalog's text in the language shown when it is called, for
 * code outside a component: a model, a toast, a `window.confirm`.
 */
export const shellText = i18n.getFixedT(null, 'shell');

/**
 * The `shell` catalog's English, for a palette command's English title,
 * which the palette searches as well as the one shown (`PaletteEntry.english`).
 */
export const shellEnglish = i18n.getFixedT('en', 'shell');
