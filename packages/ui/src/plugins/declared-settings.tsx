import type { InstalledPlugin } from '@wikistow/contracts';
import type { Json, SettingField } from '@wikistow/plugin-sdk';
import { settingFits } from '@wikistow/plugin-sdk/manifest';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { FormMessage } from '@/components/layout/auth-card';
import { Input } from '@/components/ui/input';
import { Picker } from '@/components/ui/picker';
import { Switch } from '@/components/ui/switch';
import { i18n, useT } from '../i18n';
import { useVault } from '../vault/store';
import { usePluginRuntime, usePlugins } from './runtime';

const message = (error: unknown) =>
  error instanceof Error ? error.message : i18n.t('declared.notSaved', { ns: 'plugins' });

/** Why each field's newest save failed, by its key. */
export type SaveFailures = Readonly<Record<string, string>>;

/** The newest save of each plugin's field (`<id>\n<key>`), so only it says how it went. */
const newest = new Map<string, number>();

/**
 * The settings a plugin's manifest declares (`settings`, #310), drawn by
 * the app in the plugin's settings dialog in Settings → Installed, whether or
 * not it runs:
 * each field with its value or default, saved as it is committed (on blur
 * or Enter for text and numbers, at once for the rest).
 */
export function DeclaredSettings({
  plugin,
  failed,
}: {
  plugin: InstalledPlugin;
  /**
   * Where why saves failed is kept, by whatever outlives these fields, as
   * a dialog's are taken away while a save they sent is on its way.
   */
  failed?: [SaveFailures, Dispatch<SetStateAction<SaveFailures>>];
}) {
  const { t } = useT('plugins');
  const runtime = usePluginRuntime();
  // Drawn again as the settings change, here or from the plugin.
  usePlugins();
  const vault = useVault();
  const own = useState<SaveFailures>({});
  const [errors, setErrors] = failed ?? own;
  const fields = plugin.manifest.settings ?? [];
  if (fields.length === 0) return null;
  if (vault.status !== 'unlocked') {
    return <p className="text-sm text-muted-foreground">{t('declared.locked')}</p>;
  }
  const values = runtime.settings(plugin);
  /**
   * Resolves whether it was saved. Only a field's newest save says so, as
   * an earlier one may settle after it.
   */
  const save = (key: string, value: Json) => {
    const at = `${plugin.manifest.id}\n${key}`;
    const mine = (newest.get(at) ?? 0) + 1;
    newest.set(at, mine);
    const settled = (error: string | null) => {
      if (newest.get(at) !== mine) return;
      setErrors((was) => {
        const next = { ...was };
        if (error) next[key] = error;
        else delete next[key];
        return next;
      });
    };
    return runtime.updateSettings(plugin, { [key]: value }).then(
      () => {
        settled(null);
        return true;
      },
      (failure: unknown) => {
        settled(message(failure));
        return false;
      },
    );
  };
  return (
    <section
      aria-label={t('declared.label', { name: plugin.manifest.name })}
      className="grid gap-3 rounded-control bg-muted/50 p-3 text-sm"
    >
      {fields.map((field) => (
        <Setting
          key={field.key}
          field={field}
          value={values[field.key]}
          onSave={(value) => save(field.key, value)}
        />
      ))}
      {Object.entries(errors).map(([key, error]) => (
        <FormMessage key={key}>{error}</FormMessage>
      ))}
    </section>
  );
}

function Setting({
  field,
  value,
  onSave,
}: {
  field: SettingField;
  value: Json | undefined;
  onSave: (value: Json) => Promise<boolean>;
}) {
  const id = useId();
  const described = field.description ? `${id}-about` : undefined;
  const about = field.description && (
    <p id={described} className="text-muted-foreground">
      {field.description}
    </p>
  );
  const labelled = (control: ReactNode) => (
    <div className="grid gap-1">
      <label htmlFor={id} className="font-bold">
        {field.label}
      </label>
      {about}
      {control}
    </div>
  );
  switch (field.type) {
    case 'boolean':
      return (
        <div className="flex items-start gap-3">
          <div className="grid flex-1 gap-1">
            <label htmlFor={id} className="font-bold">
              {field.label}
            </label>
            {about}
          </div>
          <Switch
            id={id}
            aria-describedby={described}
            checked={value === true}
            onCheckedChange={(on) => void onSave(on)}
          />
        </div>
      );
    case 'choice':
      return labelled(
        <Picker
          id={id}
          aria-describedby={described}
          label={field.label}
          className="w-auto min-w-48 justify-self-start"
          value={typeof value === 'string' ? value : null}
          options={field.options}
          onChange={(chosen) => void onSave(chosen)}
        />,
      );
    case 'text':
    case 'number':
      return labelled(
        <TypedSetting id={id} described={described} field={field} value={value} onSave={onSave} />,
      );
  }
}

/**
 * A text or number field, saved on blur or Enter when it changed and fits,
 * and as it goes, such as when its dialog closes, if what was typed wasn't
 * sent yet. Numbers compare by value: `05` is 5.
 */
function TypedSetting({
  id,
  described,
  field,
  value,
  onSave,
}: {
  id: string;
  described: string | undefined;
  field: Extract<SettingField, { type: 'text' | 'number' }>;
  value: Json | undefined;
  onSave: (value: Json) => Promise<boolean>;
}) {
  const { t } = useT('plugins');
  const shown = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  const [text, setText] = useState(shown);
  const [wrong, setWrong] = useState(false);
  // What was last sent, until it settles, so it isn't sent again by a blur
  // after Enter or by going: while it is on its way, what is typed is an
  // edit only if it differs from it, so the value stored is sent if typed
  // back. Only its own save settles it, not a value like it arriving, as
  // an earlier save of the same text may land first.
  const sent = useRef<{ text: string; saved: boolean } | null>(null);
  const was = useRef(shown);
  const number = field.type === 'number';
  /** Whether two texts give the same value: `7.0` is 7. */
  const same = (one: string, other: string) =>
    one === other ||
    (number && one.trim() !== '' && other.trim() !== '' && Number(one) === Number(other));
  /** What is typed, as the value stored would show it: `05` as 5. */
  const plain = (typed: string) => (number && typed.trim() !== '' ? String(Number(typed)) : typed);
  // A new value, from here or elsewhere, replaces what is typed only if
  // nothing was typed since the value before, or since what was sent, or
  // it is what was typed: an earlier save landing after the dialog closed
  // and opened again leaves what was typed since. While a save is on its
  // way, any value landing leaves what is typed too.
  useEffect(() => {
    if (was.current === shown) return;
    const before = sent.current?.text ?? was.current;
    was.current = shown;
    if (sent.current && !sent.current.saved) return;
    sent.current = null;
    setText((typed) => (same(typed, before) || same(typed, shown) ? shown : typed));
  }, [shown]);
  const commit = () => {
    if (same(text, sent.current?.text ?? shown)) {
      setWrong(false);
      return setText(plain(text));
    }
    const next = number ? Number(text) : text;
    const fits = (!number || text.trim() !== '') && settingFits(field, next);
    setWrong(!fits);
    if (!fits) return;
    const mine = { text, saved: false };
    sent.current = mine;
    void onSave(next).then((saved) => {
      if (sent.current !== mine) return;
      // Refused, it can be sent again.
      if (!saved) sent.current = null;
      // Saved, and its value shown already, or still, as when the value
      // stored was typed back: what is typed shows it, unless typed since.
      else if (same(mine.text, was.current)) {
        sent.current = null;
        const stored = was.current;
        setText((typed) => (same(typed, mine.text) ? stored : typed));
      }
      // Saved before its value is shown: that value arriving settles it.
      else mine.saved = true;
    });
  };
  // Going, it commits what was typed unless that was sent: a browser may
  // blur a field it takes away, as Chromium does, or may not, as Firefox.
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => () => latest.current(), []);
  const { min, max } = field.type === 'number' ? field : {};
  const enter =
    min !== undefined && max !== undefined
      ? t('declared.enterBetween', { min, max })
      : min !== undefined
        ? t('declared.enterFrom', { min })
        : max !== undefined
          ? t('declared.enterTo', { max })
          : t('declared.enter');
  return (
    <>
      <Input
        id={id}
        aria-describedby={described}
        aria-invalid={wrong}
        className="w-auto min-w-48 justify-self-start"
        inputMode={number ? 'decimal' : undefined}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onEnter={commit}
      />
      {wrong && (
        <p role="alert" className="text-destructive">
          {enter}
        </p>
      )}
    </>
  );
}
