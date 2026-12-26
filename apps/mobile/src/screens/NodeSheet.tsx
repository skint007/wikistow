import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { nameOf, type Action, type Held, type Offered, type RunAction } from '../manage';
import { isolated, shown } from '../pages';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { BottomSheet } from './bottom-sheet';
import { failureText, Renamed, type Acting } from './node-actions';
import { showNotice } from './Notice';
import { Button, Problem } from './parts';
import type { PagesTools } from './PagesTab';

/**
 * An action of the space's own beside the tree's, at the top of a space
 * (#1243): Name and look… before them and Delete space… after, as the
 * web's space menu orders them. Choosing one closes the sheet. `held` says
 * why it can't run now.
 */
export type ExtraItem = {
  key: string;
  label: string;
  held: string | null;
  first: boolean;
  destructive?: boolean;
  onPress: () => void;
};

/** How long Delete's second question waits, so a double tap on the first can't answer it. */
const SETTLE_MS = 600;

/** What the sheet shows: its actions, the rename form, or the delete question. */
type Step = 'actions' | 'rename' | 'delete';

/** An action's name, as the sheet and iOS's header menu list it. */
export const actionName = (words: Words, action: Action, kind: 'folder' | 'page'): string => {
  switch (action) {
    case 'rename':
      return words.manage.rename;
    case 'restyle':
      return words.looks.folderLook;
    case 'sortByName':
      return words.manage.sortByName;
    case 'moveUp':
      return words.manage.moveUp;
    case 'moveDown':
      return words.manage.moveDown;
    case 'move':
      return words.manage.move;
    case 'copy':
      return words.moves.copyTo;
    case 'share':
      return words.sharing.shareFolder;
    case 'export':
      return words.transfer.exportAction;
    case 'import':
      return words.transfer.importAction;
    case 'delete':
      return kind === 'folder' ? words.manage.deleteFolder : words.manage.deletePage;
  }
};

/** Why an action can't run now. */
export const heldText = (words: Words, held: Held) =>
  held === 'needsConnection' ? words.manage.needsConnection : words.manage.sendsFirst;

/**
 * A page or folder's actions, from a long press on its row in the tree
 * (#1241), as the web's row menus offer them (`offeredFor`). One that
 * can't run now stays, dimmed, saying why, as the web's do. Rename… asks
 * for the name in the sheet; Delete asks first, in the web's words; Move
 * to… and Copy to… open their own screen. While one runs, the sheet stays, and says what
 * went wrong if it did.
 */
export function NodeSheet({
  tools,
  acting,
  offered,
  folderName,
  currentName,
  offline,
  deleteKind,
  run,
  moveTo,
  share,
  restyle,
  transfer,
  close,
  extra = [],
  start,
}: {
  tools: PagesTools;
  acting: Acting;
  /** More actions: the space's own at its top, or Open folder (`ExtraItem`). */
  extra?: readonly ExtraItem[];
  /**
   * Chosen already, in iOS's header menu (#1518): done at once, unseen, a
   * failure said in the notice (`Notice`), or its form shown; the list of
   * actions never.
   */
  start?: Action | undefined;
  offered: readonly Offered[];
  /** For a folder, its name as written, which Rename… starts from. */
  folderName: string | null;
  /** Its name as the tree shows it now, for the sheet's title. */
  currentName: string;
  offline: boolean;
  /**
   * What deleting it does, read afresh from what waits on this phone when
   * Delete is chosen: to the trash, or gone for good, made here and never
   * sent (`deleteKind`), and for a page with changes waiting here, whether
   * to offer dropping them (`dropOffered`, #1341).
   */
  deleteKind: () => Promise<{ kind: 'trash' | 'made' | 'madeMoved'; drop: boolean }>;
  /**
   * Run an action; it throws what went wrong. A delete drops the page's
   * changes waiting here with `dropChanges`, and one that would go for good
   * fails unless the person was told (`mayDrop`, #1618); a rename goes over
   * the name the form last showed, `shown`, only.
   */
  run: (
    action: RunAction,
    name?: string,
    options?: { dropChanges?: boolean; mayDrop?: boolean; shown?: string },
  ) => Promise<void>;
  /** Move to…, or Copy to… for `copy`, on their own screen. */
  moveTo: (copy: boolean) => void;
  /** Share… for a folder (#1260): its Share screen, as the web's folder menu opens it. */
  share: () => void;
  /** Emoji and colour… for a folder (#1244): its own screen, as the web's folder menu opens its dialog. */
  restyle: () => void;
  /** Export… or Import… for a folder or the space (#1273): its own screen. */
  transfer: (action: 'export' | 'import') => void;
  close: () => void;
}) {
  const styles = useStyles();
  const { words } = tools;
  const [step, setStep] = useState<Step>(start === 'rename' ? 'rename' : 'actions');
  const [name, setName] = useState(folderName ?? '');
  // The folder's name as Rename… last showed it, from when its form opened:
  // someone's rename the tree loads meanwhile shows once Save meets it (#1303).
  const [renaming, setRenaming] = useState(folderName ?? '');
  const [busy, setBusy] = useState(false);
  // What deleting does, once read; nothing is deleted until it is.
  const [kind, setKind] = useState<'trash' | 'made' | 'madeMoved' | null>(null);
  // Counts Delete's questions: one cancelled, or asked over, mustn't change
  // what the one shown says, under a tap on its button.
  const question = useRef(0);
  // For a page with changes waiting here: whether dropping them is offered, and chosen.
  const [dropOffered, setDropOffered] = useState(false);
  const [dropChanges, setDropChanges] = useState(false);
  // Delete's question just changed to one that goes for good: its button
  // waits, so a double tap on the one before can't answer it.
  const [settling, setSettling] = useState(false);
  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling]);
  const [problem, setProblem] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  // What it shows is no longer theirs to do, as the owner check came back,
  // or nothing is: the sheet goes, rather than act on what was allowed before.
  const allowed = (action: Action) => offered.some((each) => each.action === action && !each.held);
  const stale = step === 'actions' ? offered.length + extra.length === 0 : !allowed(step);
  useEffect(() => {
    if (stale && !busy) close();
  }, [stale, busy, close]);

  const go = async (action: RunAction, typed?: string) => {
    if (busy || !allowed(action)) return;
    setBusy(true);
    setProblem(null);
    try {
      await run(
        action,
        typed,
        action === 'delete'
          ? {
              dropChanges: dropOffered && dropChanges,
              mayDrop: kind === 'made' || kind === 'madeMoved',
            }
          : action === 'rename'
            ? { shown: renaming }
            : {},
      );
      if (!gone.current) close();
    } catch (error) {
      if (start !== undefined && step === 'actions') {
        // Run unseen: said in the notice, as another sheet may be open by
        // now, or the screen left, and this one is done with.
        const text = failureText(tools, error);
        if (text === null) tools.signedOut();
        else showNotice({ ctx: tools.ctx, message: text, failed: true });
        if (!gone.current) close();
        return;
      }
      if (gone.current) return;
      if (error instanceof tools.library.manage.DropsForGood) {
        // Told the trash, as what waits here couldn't be read then: nothing
        // went, and the sheet asks again, saying it goes for good (#1618).
        const again = await deleteKind().catch(() => null);
        if (gone.current) return;
        // Still unread, a folder is said to go with everything in it: that
        // may say too much goes, never too little.
        setKind(again?.kind === 'madeMoved' ? 'madeMoved' : 'made');
        setDropOffered(false);
        setSettling(true);
        setProblem(words.manage.madeHere);
        return;
      }
      // What was typed stays, and the next Save goes over the name now shown.
      if (error instanceof Renamed) setRenaming(error.to);
      const text = failureText(tools, error);
      if (text === null) tools.signedOut();
      else setProblem(text);
    } finally {
      if (!gone.current) setBusy(false);
    }
  };

  const pick = (action: Action) => {
    if (action === 'move' || action === 'copy') return moveTo(action === 'copy');
    if (action === 'share') return share();
    if (action === 'restyle') return restyle();
    if (action === 'export' || action === 'import') return transfer(action);
    if (action === 'rename') {
      setName(folderName ?? '');
      setRenaming(folderName ?? '');
      return setStep('rename');
    }
    if (action === 'delete') {
      setKind(null);
      setDropOffered(false);
      setDropChanges(false);
      setStep('delete');
      question.current += 1;
      const asked = question.current;
      void deleteKind().then(
        (found) => {
          if (gone.current || asked !== question.current) return;
          setKind(found.kind);
          setDropOffered(found.drop);
        },
        // Unread: said as what it would be for the server's, with the trash,
        // and asked again if it isn't so (`DropsForGood`).
        () => !gone.current && asked === question.current && setKind('trash'),
      );
      return;
    }
    void go(action);
  };

  const started = useRef(false);
  useEffect(() => {
    if (start === undefined || started.current) return;
    started.current = true;
    if (allowed(start)) pick(start);
    else close();
  });
  // Chosen in the header's menu, the list isn't shown behind it: only its form.
  const listed = step === 'actions' && start === undefined;

  // Running unseen: nothing is drawn, nor kept over the screen.
  if (!listed && step === 'actions') return null;

  const title = isolated(shown(currentName));
  return (
    <BottomSheet
      close={close}
      held={busy}
      closeLabel={words.edit.cancel}
      typed
      testID="node-sheet"
      style={styles.sheet}
    >
      <ScrollView contentContainerStyle={styles.lines} keyboardShouldPersistTaps="handled">
        {listed && (
          <>
            <Text style={styles.title} accessibilityRole="header" numberOfLines={2}>
              {title}
            </Text>
            {extra
              .filter((item) => item.first)
              .map((item) => (
                <ExtraLine key={item.key} item={item} busy={busy} close={close} />
              ))}
            {offered.map(({ action, held }) => (
              <Pressable
                key={action}
                testID={`node-${action}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: held !== null || busy }}
                accessibilityHint={held ? heldText(words, held) : undefined}
                disabled={held !== null || busy}
                onPress={() => pick(action)}
                style={({ pressed }) => [styles.item, pressed && styles.pressed]}
              >
                <Text
                  style={[
                    styles.itemText,
                    action === 'delete' && styles.destructive,
                    held !== null && styles.off,
                  ]}
                >
                  {actionName(words, action, acting.kind)}
                </Text>
                {held && <Text style={styles.hint}>{heldText(words, held)}</Text>}
              </Pressable>
            ))}
            {extra
              .filter((item) => !item.first)
              .map((item) => (
                <ExtraLine key={item.key} item={item} busy={busy} close={close} />
              ))}
          </>
        )}
        {step === 'rename' && (
          <>
            <Text style={styles.title} accessibilityRole="header">
              {filled(words.manage.renameTitle, { name: isolated(shown(renaming)) })}
            </Text>
            <Text style={styles.hint}>
              {words.manage.renameNote}
              {offline ? ` ${words.manage.savedHere}` : ''}
            </Text>
            <TextInput
              testID="node-rename-name"
              style={styles.input}
              value={name}
              onChangeText={setName}
              maxLength={200}
              editable={!busy}
              autoFocus
              selectTextOnFocus
              accessibilityLabel={words.manage.name}
              returnKeyType="done"
              onSubmitEditing={() => {
                const typed = nameOf(name);
                if (typed !== null) void go('rename', typed);
              }}
            />
          </>
        )}
        {step === 'delete' && (
          <>
            <Text style={styles.title} accessibilityRole="header">
              {filled(words.manage.deleteTitle, { name: title })}
            </Text>
            <Text style={styles.hint}>
              {kind === null
                ? ''
                : kind === 'made'
                  ? words.manage.deleteMade
                  : kind === 'madeMoved'
                    ? words.manage.deleteMadeMoved
                    : offline
                      ? words.manage.deleteOffline
                      : words.manage.deleteNote}
            </Text>
            {/* As the web's dialog: changes saved here and not sent go first, or are dropped. */}
            {kind !== null && dropOffered && (
              <View style={styles.option}>
                <Text style={[styles.hint, styles.grow]}>{words.manage.dropChanges}</Text>
                <Switch
                  testID="node-delete-drop"
                  accessibilityLabel={words.manage.dropChanges}
                  value={dropChanges}
                  disabled={busy}
                  onValueChange={setDropChanges}
                />
              </View>
            )}
          </>
        )}
        {problem && <Problem>{problem}</Problem>}
      </ScrollView>
      {step !== 'actions' && (
        <View style={styles.actions}>
          <Button
            quiet
            disabled={busy}
            label={words.edit.cancel}
            onPress={() => (problem || start !== undefined ? close() : setStep('actions'))}
          />
          {step === 'rename' ? (
            <Button
              testID="node-rename-save"
              busy={busy}
              disabled={nameOf(name) === null}
              label={words.manage.save}
              onPress={() => {
                const typed = nameOf(name);
                if (typed !== null) void go('rename', typed);
              }}
            />
          ) : (
            <Button
              testID="node-delete-confirm"
              busy={busy}
              disabled={kind === null || settling}
              label={
                kind === 'made' || kind === 'madeMoved'
                  ? words.trash.deleteForGood
                  : words.manage.deleteButton
              }
              onPress={() => void go('delete')}
            />
          )}
        </View>
      )}
    </BottomSheet>
  );
}

/** One of the space's own actions in the sheet, drawn as the tree's are. */
function ExtraLine({ item, busy, close }: { item: ExtraItem; busy: boolean; close: () => void }) {
  const styles = useStyles();
  const off = item.held !== null || busy;
  return (
    <Pressable
      testID={`space-${item.key}`}
      accessibilityRole="button"
      accessibilityState={{ disabled: off }}
      accessibilityHint={item.held ?? undefined}
      disabled={off}
      onPress={() => {
        close();
        item.onPress();
      }}
      style={({ pressed }) => [styles.item, pressed && styles.pressed]}
    >
      <Text
        style={[
          styles.itemText,
          item.destructive && styles.destructive,
          item.held !== null && styles.off,
        ]}
      >
        {item.label}
      </Text>
      {item.held && <Text style={styles.hint}>{item.held}</Text>}
    </Pressable>
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1 },
  sheet: { maxHeight: '80%', paddingHorizontal: space.medium, gap: space.medium },
  lines: { gap: space.small },
  title: { fontSize: 17, fontWeight: '700', color: colors.foreground, marginBottom: space.small },
  item: { minHeight: 48, justifyContent: 'center', paddingHorizontal: space.small },
  itemText: { fontSize: 16, color: colors.foreground },
  destructive: { color: colors.problem },
  off: { color: colors.muted },
  pressed: { backgroundColor: colors.background },
  hint: { fontSize: 14, lineHeight: 20, color: colors.muted },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    paddingHorizontal: space.medium,
    fontSize: 16,
    color: colors.foreground,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: space.small },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.small, paddingTop: space.small },
}));
