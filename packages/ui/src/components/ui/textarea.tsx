import type * as React from 'react';
import { withEnter } from './input';

/**
 * A text area, styled by its `className`. `onEnter` hears Enter, but never
 * the one that ends an IME's composition; it reads Shift, Ctrl and the like
 * itself, as a new line or sending is each box's to say.
 */
function Textarea({
  onKeyDown,
  onEnter,
  ...props
}: React.ComponentProps<'textarea'> & {
  onEnter?: React.KeyboardEventHandler<HTMLTextAreaElement>;
}) {
  return <textarea data-slot="textarea" {...props} onKeyDown={withEnter(onKeyDown, onEnter)} />;
}

export { Textarea };
