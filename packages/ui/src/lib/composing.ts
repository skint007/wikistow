import type { KeyboardEvent } from 'react';

/**
 * Whether a key ends an IME's composition, and so is the IME's: Safari
 * sends the Enter that does with `isComposing` false, and key code 229.
 */
export const composing = (event: KeyboardEvent<HTMLElement>) => composingKey(event.nativeEvent);

/** `composing`, for a key event from the DOM, not React, as the visual editor's math field has (#875). */
export const composingKey = (event: globalThis.KeyboardEvent) =>
  event.isComposing || event.keyCode === 229;

/**
 * Whether a key is an Enter for the field, not the one that ends an IME's
 * composition (Japanese, Chinese, Korean input), which is the IME's.
 * `Input` and `Textarea` take `onEnter` instead; this is for other fields.
 */
export const isEnter = (event: KeyboardEvent<HTMLElement>) =>
  event.key === 'Enter' && !composing(event);
