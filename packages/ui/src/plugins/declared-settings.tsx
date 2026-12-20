import type { InstalledPlugin } from '@wikistow/contracts';
import type { Json, SettingField } from '@wikistow/plugin-sdk';
import { TypedEntry, typedText, type TypedField } from '@wikistow/client/plugin-manage';
import {
  useEffect,
  useId,
  useReducer,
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
  field: TypedField;
  value: Json | undefined;
  onSave: (value: Json) => Promise<boolean>;
}) {
  const { t } = useT('plugins');
  const shown = typedText(value);
  // What is typed and sent, and which save settles it (`TypedEntry`).
  const [entry] = useState(() => new TypedEntry(field, shown));
  entry.field = field;
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const number = field.type === 'number';
  useEffect(() => {
    entry.shown(shown);
    redraw();
  }, [shown]);
  const commit = () => {
    const sent = entry.commit();
    redraw();
    if (!sent) return;
    void onSave(sent.value).then((saved) => {
      sent.settle(saved);
      redraw();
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
        aria-invalid={entry.wrong}
        className="w-auto min-w-48 justify-self-start"
        inputMode={number ? 'decimal' : undefined}
        value={entry.text}
        onChange={(event) => {
          entry.type(event.target.value);
          redraw();
        }}
        onBlur={commit}
        onEnter={commit}
      />
      {entry.wrong && (
        <p role="alert" className="text-destructive">
          {enter}
        </p>
      )}
    </>
  );
}
