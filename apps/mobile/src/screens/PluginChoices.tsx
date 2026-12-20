// A plugin's choices on its screen under You → Installed (#1383), as the
// web's plugin pane has them (`packages/ui/src/plugins/page-access.tsx`,
// `declared-settings.tsx` and the pane's Off in this browser): Page access,
// its declared Settings, and Off on this phone. What they decide is the
// client library's; what they send is `plugin-choices.ts`.
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@wikistow/client/api';
import {
  placeOf,
  plainTyped,
  sameTyped,
  settingsWithDefaults,
  typedText,
  typedValue,
  withScope,
  type Json,
  type SettingField,
  type TypedField,
} from '@wikistow/client/plugin-manage';
import type { InstalledPlugin, PluginScope, SpaceId } from '@wikistow/contracts';
import { useEffect, useRef, useState } from 'react';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import { pluginsOffHere } from '../device';
import {
  enterText,
  placesOf,
  scopeLine,
  settingsSavesIn,
  setAccess,
  spaceIdsOf,
  storedSettings,
} from '../plugin-choices';
import { approvalsOf, pluginMessage } from '../plugin-settings';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import { SheetChoice } from './AgentPickForm';
import { live, sharedOptions, spacesOptions, treeOptions, type PagesTools } from './PagesTab';
import { Failure, PaneCard, PaneLine, Said, type usePluginActs } from './plugin-parts';
import { useSheet } from './sharing-parts';
import { SmallButton } from './sheet-parts';

type Acts = ReturnType<typeof usePluginActs>;

/**
 * Off on this phone, for a plugin on for the account (#312): it stays on
 * for the account and on every other device. Kept on this phone, so it
 * changes offline too.
 */
export function OffHereLine({
  tools,
  plugin,
  offHere,
}: {
  tools: PagesTools;
  plugin: InstalledPlugin;
  offHere: boolean;
}) {
  const w = tools.words.pluginChoices;
  const colors = useColors();
  const id = plugin.manifest.id;
  return (
    <PaneLine name={w.thisPhone} note={offHere ? w.offPhone : w.offHereNote}>
      <Switch
        testID="pane-on-here"
        accessibilityLabel={filled(w.onPhone, { name: plugin.manifest.name })}
        value={!offHere}
        onValueChange={(on) => {
          const kept = pluginsOffHere.of(tools.ctx);
          const others = kept.get().filter((each) => each !== id);
          kept.set(on ? others : [...others, id]);
          // Every page running it hears, and this screen draws again.
          tools.plugins?.changed();
        }}
        trackColor={{ true: colors.primary, false: colors.border }}
      />
    </PaneLine>
  );
}

/**
 * Where the plugin may read, or read and write, for the account: each
 * place it was given, with Remove, then a space or folder to add, with
 * Read or Read and write where its manifest asks to write (`most`).
 */
export function PageAccessCard({
  tools,
  plugin,
  acts,
}: {
  tools: PagesTools;
  plugin: InstalledPlugin;
  acts: Acts;
}) {
  const { words, ctx } = tools;
  const w = words.pluginChoices;
  const styles = useStyles();
  const queries = useQueryClient();
  const [sheet, showSheet] = useSheet(words);
  const { id, access: most } = plugin.manifest;
  const spaces = useQuery(spacesOptions(tools, queries)).data ?? [];
  const shared = useQuery(sharedOptions(tools)).data ?? [];
  const spaceIds = spaceIdsOf(spaces, shared);
  const trees = useQueries({
    queries: spaceIds.map((spaceId) => treeOptions(tools, spaceId as SpaceId)),
  });
  const places = placesOf(
    w,
    words.pages.unreadableFolder,
    spaceIds.map((spaceId, at) => ({
      spaceId,
      space: spaces.find((each) => each.id === spaceId) ?? null,
      folders: trees[at]?.data?.folders ?? [],
    })),
  );
  const scopes: readonly PluginScope[] =
    approvalsOf(ctx).find((approval) => approval.id === id)?.access ?? [];
  const [place, setPlace] = useState<string | null>(null);
  const [access, setAccessChoice] = useState<PluginScope['access']>('read');
  const chosen = places.find((each) => each.value === place) ?? null;
  const busy = acts.busy !== null;
  const save = (next: readonly PluginScope[]) => acts.run('access', () => setAccess(ctx, id, next));
  return (
    <PaneCard title={w.accessTitle}>
      {scopes.length === 0 ? (
        <Said muted>{w.none}</Said>
      ) : (
        <View style={styles.list} accessibilityLabel={w.accessTitle}>
          {scopes.map((scope, at) => {
            const line = scopeLine(w, placeOf(places, scope)?.label ?? w.gone, scope.access);
            return (
              <View key={`${scope.spaceId}:${scope.folderId}`} style={styles.scope}>
                <Text style={styles.scopeText}>{line}</Text>
                <SmallButton
                  testID={`access-remove-${at}`}
                  label={w.remove}
                  accessibilityLabel={`${w.remove}: ${line}`}
                  disabled={busy}
                  onPress={() => void save(scopes.filter((_, other) => other !== at))}
                />
              </View>
            );
          })}
        </View>
      )}
      <SheetChoice
        testID="access-where"
        label={w.where}
        value={chosen?.label ?? w.choose}
        disabled={busy || places.length === 0}
        onPress={() =>
          showSheet(
            w.where,
            places.map((each) => ({
              id: `access-place-${each.value}`,
              label: each.value === place ? `✓ ${each.label}` : each.label,
              run: () => setPlace(each.value),
            })),
          )
        }
      />
      {most === 'write' && (
        <SheetChoice
          testID="access-level"
          label={w.access}
          value={access === 'write' ? w.write : w.read}
          disabled={busy}
          onPress={() =>
            showSheet(
              w.access,
              (['read', 'write'] as const).map((each) => {
                const label = each === 'write' ? w.write : w.read;
                return {
                  id: `access-level-${each}`,
                  label: each === access ? `✓ ${label}` : label,
                  run: () => setAccessChoice(each),
                };
              }),
            )
          }
        />
      )}
      <View style={styles.actions}>
        <SmallButton
          testID="access-add"
          label={w.add}
          disabled={busy || !chosen}
          onPress={() => {
            if (!chosen) return;
            void save(withScope(scopes, chosen, access, most)).then((saved) => {
              if (saved) setPlace(null);
            });
          }}
        />
      </View>
      {sheet}
    </PaneCard>
  );
}

/** The newest save of each plugin's field (`<id>\n<key>`), so only it says how it went. */
const newest = new Map<string, number>();

/**
 * The settings the plugin's manifest declares (#310), as the web's
 * settings dialog draws them: each field with its value or default, saved
 * as it is committed (when a text or number field is left or submitted, at
 * once for the rest), checked against its field. Its own settings sections
 * wait for the phone's plugin regions.
 */
export function DeclaredSettingsCard({
  tools,
  plugin,
}: {
  tools: PagesTools;
  plugin: InstalledPlugin;
}) {
  const { words, ctx } = tools;
  const w = words.pluginChoices;
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const fields = plugin.manifest.settings ?? [];
  if (fields.length === 0) return null;
  const id = plugin.manifest.id;
  const values = settingsWithDefaults(fields, storedSettings(ctx, id));
  /** Resolves whether it was kept. Only a field's newest save says so, as an earlier one may settle after it. */
  const save = (key: string, value: Json): Promise<boolean> => {
    const at = `${id}\n${key}`;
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
    if (!live(tools)) {
      settled(words.pagePublish.needsConnection);
      return Promise.resolve(false);
    }
    return settingsSavesIn(ctx)
      .save(ctx, plugin, { [key]: value })
      .then(
        () => {
          settled(null);
          // Every page running it reads them afresh, and this screen draws again.
          tools.plugins?.changed();
          return true;
        },
        (error: unknown) => {
          if (error instanceof ApiError && error.code === 'unauthenticated') tools.signedOut();
          settled(
            error instanceof Error && error.name === 'PluginError'
              ? error.message
              : pluginMessage(words, error),
          );
          return false;
        },
      );
  };
  return (
    <PaneCard title={w.settingsTitle}>
      <Said muted>{w.settingsNote}</Said>
      {fields.map((field) => (
        <Setting
          key={field.key}
          tools={tools}
          field={field}
          value={values[field.key]}
          onSave={(value) => save(field.key, value)}
        />
      ))}
      {Object.entries(errors).map(([key, error]) => (
        <Failure key={key}>{filled(w.notSaved, { error })}</Failure>
      ))}
    </PaneCard>
  );
}

function Setting({
  tools,
  field,
  value,
  onSave,
}: {
  tools: PagesTools;
  field: SettingField;
  value: Json | undefined;
  onSave: (value: Json) => Promise<boolean>;
}) {
  const styles = useStyles();
  const colors = useColors();
  const about = field.description ? <Said muted>{field.description}</Said> : null;
  switch (field.type) {
    case 'boolean':
      return (
        <View style={styles.switchLine}>
          <View style={styles.grow}>
            <Text style={styles.label}>{field.label}</Text>
            {about}
          </View>
          <Switch
            testID={`setting-${field.key}`}
            accessibilityLabel={field.label}
            value={value === true}
            onValueChange={(on) => void onSave(on)}
            trackColor={{ true: colors.primary, false: colors.border }}
          />
        </View>
      );
    case 'choice':
      return (
        <View style={styles.field}>
          <Text style={styles.label}>{field.label}</Text>
          {about}
          <View
            style={styles.chips}
            accessibilityRole="radiogroup"
            accessibilityLabel={field.label}
          >
            {field.options.map((option) => {
              const on = option.value === value;
              return (
                <Pressable
                  key={option.value}
                  testID={`setting-${field.key}-${option.value}`}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on, checked: on }}
                  onPress={() => {
                    if (!on) void onSave(option.value);
                  }}
                  style={({ pressed }) => [
                    styles.chip,
                    on && styles.chipOn,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.chipLabel, on && styles.chipLabelOn]}>{option.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      );
    case 'text':
    case 'number':
      return (
        <View style={styles.field}>
          <Text style={styles.label}>{field.label}</Text>
          {about}
          <TypedSetting tools={tools} field={field} value={value} onSave={onSave} />
        </View>
      );
  }
}

/**
 * A text or number field, saved when it is left or submitted, if it
 * changed and fits, and as the screen goes if what was typed wasn't sent
 * yet. Numbers compare by value: `05` is 5. A value arriving from
 * elsewhere replaces what is typed only if nothing was typed since.
 */
function TypedSetting({
  tools,
  field,
  value,
  onSave,
}: {
  tools: PagesTools;
  field: TypedField;
  value: Json | undefined;
  onSave: (value: Json) => Promise<boolean>;
}) {
  const w = tools.words.pluginChoices;
  const styles = useStyles();
  const colors = useColors();
  const shown = typedText(value);
  const [text, setText] = useState(shown);
  const [wrong, setWrong] = useState(false);
  // What was last sent, until it settles, so leaving after submitting
  // doesn't send it again.
  const sent = useRef<string | null>(null);
  const was = useRef(shown);
  const same = (one: string, other: string) => sameTyped(field, one, other);
  useEffect(() => {
    if (was.current === shown) return;
    const before = sent.current ?? was.current;
    was.current = shown;
    sent.current = null;
    setText((typed) => (same(typed, before) || same(typed, shown) ? shown : typed));
  }, [shown]);
  const commit = () => {
    if (same(text, sent.current ?? shown)) {
      setWrong(false);
      setText(plainTyped(field, text));
      return;
    }
    const next = typedValue(field, text);
    setWrong(next === null);
    if (next === null) return;
    sent.current = text;
    void onSave(next).then((saved) => {
      // Refused, it can be sent again.
      if (!saved && sent.current === text) sent.current = null;
    });
  };
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => () => latest.current(), []);
  return (
    <>
      <TextInput
        testID={`setting-${field.key}`}
        accessibilityLabel={field.label}
        style={[styles.input, wrong && styles.inputWrong]}
        value={text}
        onChangeText={setText}
        onBlur={commit}
        onSubmitEditing={commit}
        keyboardType={field.type === 'number' ? 'numeric' : 'default'}
        returnKeyType="done"
        placeholderTextColor={colors.muted}
      />
      {wrong && <Failure>{enterText(w, field)}</Failure>}
    </>
  );
}

const useStyles = themed((colors) => ({
  list: { gap: space.small },
  scope: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.small,
  },
  scopeText: { flex: 1, minWidth: 160, fontSize: 15, lineHeight: 21, color: colors.foreground },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  field: { gap: 6 },
  label: { fontSize: 15, fontWeight: '700', color: colors.foreground },
  grow: { flex: 1, gap: 2 },
  switchLine: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  chipLabel: { fontSize: 14, fontWeight: '700', color: colors.foreground },
  chipLabelOn: { color: colors.onPrimary },
  pressed: { opacity: 0.7 },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    color: colors.foreground,
    paddingHorizontal: space.medium,
    fontSize: 16,
  },
  inputWrong: { borderColor: colors.problem },
}));
