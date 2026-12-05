import type { ComponentProps } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput, type PasswordWhat } from '@/components/ui/password-input';

/**
 * A labelled input with its validation message, wired for screen readers. A
 * password field gets a button to show what is typed; its name says
 * "passphrase" when the label does, unless `what` says otherwise: a label
 * in another language may not, so a passphrase's field says so.
 */
export function Field({
  label,
  error,
  id,
  what,
  ...input
}: ComponentProps<typeof Input> & {
  label: string;
  error?: string | undefined;
  id: string;
  what?: PasswordWhat;
}) {
  const errorId = `${id}-error`;
  const shared = {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  } as const;
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      {input.type === 'password' ? (
        <PasswordInput
          {...shared}
          {...input}
          what={what ?? (/passphrase/i.test(label) ? 'passphrase' : 'password')}
        />
      ) : (
        <Input {...shared} {...input} />
      )}
      {error && (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
