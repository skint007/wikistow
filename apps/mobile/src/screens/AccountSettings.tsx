// You → Account (#1263): the account's name, avatar and email, each changed
// in place, as the web's Settings → Account (`packages/ui/src/settings/
// account.tsx`, `packages/ui/src/account/avatar-settings.tsx`). Each asks the
// server, so each needs the connection, as on the web.
import { ApiError } from '@wikistow/client/api';
import type { accountRoutes } from '@wikistow/contracts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Image, Text, View } from 'react-native';
import {
  accountMessage,
  avatarAddress,
  avatarFormats,
  emailProblem,
  imageProblem,
  nameProblem,
  removeAvatar,
  requestEmail,
  saveListed,
  saveName,
  sizeProblem,
  uploadAvatar,
  type PickedImage,
} from '../account-settings';
import { codeOf, securityApi } from '../account-security';
import {
  avatarBusy,
  avatarChange,
  avatarOwner,
  changeAvatar,
  onAvatarChange,
  settleAvatar,
  type AvatarChange,
  type AvatarStatus,
} from '../avatar-pick';
import { imageBytes, pickAvatar } from '../device';
import { themed } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';
import {
  Hint,
  LabelledField,
  Notice,
  SettingRow,
  SettingsSection,
  SwitchRow,
} from './settings-parts';
import { heard, useReauth, type SecurityTools } from './SignInSettings';

/** The account as the server last answered for it. */
export interface ShownAccount {
  id: string;
  name: string;
  email: string;
  avatar: accountRoutes.AvatarId | null;
  /** Null from a server without the setting, which lists everyone. */
  listed: boolean | null;
}

/** Up to two initials from a name, or `?` for none, as the web's. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('') || '?';

/**
 * A person's round avatar, as the web's: their image, or their initials
 * when they have none or it doesn't load (an SVG, which the phone doesn't
 * draw, shows initials too). Decoration only: a screen reader skips it.
 */
export function Avatar({
  name,
  source,
  size,
}: {
  name: string;
  /** The image's address, or null for initials. */
  source: string | null;
  size: number;
}) {
  const styles = useStyles();
  // The image that failed to load, so a replaced one gets its own try.
  const [failed, setFailed] = useState<string | null>(null);
  const image = source !== null && source !== failed;
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}
    >
      {image ? (
        <Image
          source={{ uri: source }}
          style={{ width: size, height: size }}
          onError={() => setFailed(source)}
        />
      ) : (
        // The circle keeps its size, so its letters do too.
        <Text allowFontScaling={false} style={[styles.initials, { fontSize: size * 0.4 }]}>
          {initials(name)}
        </Text>
      )}
    </View>
  );
}

/**
 * What a message says, worded as it is drawn: a language chosen while it
 * shows words it again, as the web's notices do.
 */
type Said = (words: Words) => string;

/** What came of a change, said under its form. */
type Outcome = { tone: 'problem' | 'notice'; say: Said } | null;

function OutcomeLine({
  outcome,
  words,
  testID,
}: {
  outcome: Outcome;
  words: Words;
  testID: string;
}) {
  if (!outcome) return null;
  return outcome.tone === 'problem' ? (
    <Problem>{outcome.say(words)}</Problem>
  ) : (
    <Notice testID={testID}>{outcome.say(words)}</Notice>
  );
}

function Offline({ tools }: { tools: SecurityTools }) {
  if (tools.online) return null;
  return (
    <Hint>{filled(tools.words.security.needsConnection, { server: tools.session.server })}</Hint>
  );
}

/**
 * The Account section, under You. `account` is what the server last said;
 * a change asks it again (`recheck`), so every place the account shows
 * follows.
 */
export function AccountSettings({
  tools,
  account,
}: {
  tools: SecurityTools;
  account: ShownAccount;
}) {
  const w = tools.words.you;
  const { withReauth, prompt } = useReauth(tools);
  return (
    <SettingsSection testID="account-settings">
      <SettingRow name={w.name} state={account.name} testID="row-name">
        <NameForm tools={tools} current={account.name} />
      </SettingRow>
      <AvatarRow tools={tools} account={account} />
      <SettingRow name={w.email} state={account.email} testID="row-email">
        <EmailForm tools={tools} current={account.email} withReauth={withReauth} />
      </SettingRow>
      {account.listed !== null && (
        <SettingRow
          name={w.listed}
          state={account.listed ? w.listedOn : w.listedOff}
          testID="row-listed"
        >
          <ListedChoice tools={tools} account={account} listed={account.listed} />
        </SettingRow>
      )}
      {prompt}
    </SettingsSection>
  );
}

/** Mounted only while its row is open: what was typed goes when it closes, as on the web. */
function NameForm({ tools, current }: { tools: SecurityTools; current: string }) {
  const { words } = tools;
  const w = words.you;
  const [name, setName] = useState(current);
  const [problem, setProblem] = useState<Said | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);
  const alive = useAlive();

  const submit = async () => {
    if (busy || !tools.online) return;
    const typed = name;
    const found = nameProblem(words, typed) !== null;
    setProblem(found ? () => (said: Words) => nameProblem(said, typed) ?? '' : null);
    setOutcome(null);
    if (found) return;
    setBusy(true);
    try {
      const saved = await saveName(securityApi(tools.session, tools.send), name);
      tools.recheck();
      if (!alive.current) return;
      setName(saved);
      setOutcome({ tone: 'notice', say: (said) => said.you.nameChanged });
    } catch (error) {
      heard(tools.recheck, error);
      if (alive.current)
        setOutcome({ tone: 'problem', say: (said) => accountMessage(said, error) });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <>
      <Hint>{w.nameExplanation}</Hint>
      <LabelledField
        testID="new-name"
        label={w.nameLabel}
        value={name}
        onChangeText={setName}
        problem={problem?.(words) ?? null}
        autoCapitalize="words"
        autoComplete="name"
        textContentType="name"
        editable={!busy}
        onSubmitEditing={() => void submit()}
      />
      <OutcomeLine outcome={outcome} words={words} testID="name-changed" />
      <Offline tools={tools} />
      <Button
        testID="change-name"
        label={w.nameSubmit}
        busy={busy}
        disabled={!tools.online}
        onPress={() => void submit()}
      />
    </>
  );
}

/** Mounted only while its row is open. Asking for a new address needs a recent sign-in. */
function EmailForm({
  tools,
  current,
  withReauth,
}: {
  tools: SecurityTools;
  current: string;
  withReauth: ReturnType<typeof useReauth>['withReauth'];
}) {
  const { words } = tools;
  const w = words.you;
  const [email, setEmail] = useState('');
  const [problem, setProblem] = useState<Said | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);
  const alive = useAlive();

  const submit = async () => {
    if (busy || !tools.online) return;
    const typed = email;
    const found = emailProblem(words, typed, current) !== null;
    setProblem(found ? () => (said: Words) => emailProblem(said, typed, current) ?? '' : null);
    setOutcome(null);
    if (found) return;
    const sentTo = email.trim();
    setBusy(true);
    try {
      await withReauth(() => requestEmail(securityApi(tools.session, tools.send), sentTo));
      if (!alive.current) return;
      setEmail('');
      setOutcome({
        tone: 'notice',
        say: (said) => filled(said.you.emailSent, { email: sentTo, current }),
      });
    } catch (error) {
      heard(tools.recheck, error);
      if (alive.current)
        setOutcome({ tone: 'problem', say: (said) => accountMessage(said, error) });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <>
      <Hint>{w.emailExplanation}</Hint>
      <LabelledField
        testID="new-email"
        label={w.emailLabel}
        value={email}
        onChangeText={setEmail}
        problem={problem?.(words) ?? null}
        keyboardType="email-address"
        autoComplete="email"
        textContentType="emailAddress"
        editable={!busy}
        onSubmitEditing={() => void submit()}
      />
      <OutcomeLine outcome={outcome} words={words} testID="email-sent" />
      <Offline tools={tools} />
      <Button
        testID="change-email"
        label={w.emailSubmit}
        busy={busy}
        disabled={!tools.online}
        onPress={() => void submit()}
      />
    </>
  );
}

/** Whether the list of people others pick from shows this account, as the web's row. */
function ListedChoice({
  tools,
  account,
  listed,
}: {
  tools: SecurityTools;
  account: ShownAccount;
  listed: boolean;
}) {
  const { words } = tools;
  const w = words.you;
  // The choice made here, until the server next says who this is.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const alive = useAlive();
  useEffect(() => setChosen(null), [account]);

  const save = async (next: boolean) => {
    if (busy || !tools.online) return;
    setChosen(next);
    setOutcome(null);
    setBusy(true);
    try {
      await saveListed(securityApi(tools.session, tools.send), next);
      tools.recheck();
    } catch (error) {
      heard(tools.recheck, error);
      if (!alive.current) return;
      setChosen(null);
      setOutcome({ tone: 'problem', say: (said) => accountMessage(said, error) });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <>
      <SwitchRow
        testID="listed"
        name={w.listed}
        value={chosen ?? listed}
        disabled={busy || !tools.online}
        onChange={(on) => void save(on)}
      />
      <Hint>{w.listedAbout}</Hint>
      <OutcomeLine outcome={outcome} words={words} testID="listed-failed" />
      <Offline tools={tools} />
    </>
  );
}

const IDLE: AvatarStatus = { kind: 'idle' };

/**
 * Choose an image from the phone's photos, see it, then save it, or
 * remove the one saved, as the web's Avatar row. A chosen image shows in
 * place until it is saved or dropped. The change is the account's, kept
 * apart from the row (`avatar-pick.ts`): a vault locked under the picker,
 * or during an upload, shows what came of it once open again.
 */
function AvatarRow({ tools, account }: { tools: SecurityTools; account: ShownAccount }) {
  const { words } = tools;
  const w = words.you;
  const styles = useStyles();
  const id = avatarOwner(tools.session.server, account.id);
  const { chosen, status } = useSyncExternalStore(onAvatarChange, () => avatarChange(id));
  const change = (next: Partial<AvatarChange>) => changeAvatar(id, next);
  // What came of an upload or removal: only while the change is still this account's.
  const settle = (next: Partial<AvatarChange>) => settleAvatar(id, next);
  // Whether the chosen image drew: it can't be saved before.
  const [drawable, setDrawable] = useState(false);
  useEffect(() => setDrawable(false), [chosen]);
  const busy = status.kind === 'uploading' || status.kind === 'removing';
  const saved =
    account.avatar === null ? null : avatarAddress(tools.session.server, account.avatar);

  const choose = async () => {
    let picked: PickedImage | null;
    try {
      picked = await pickAvatar();
    } catch {
      // The picker couldn't give the image, as one its cropper can't read.
      change({ status: { kind: 'failed', say: (said) => said.you.avatarDamaged } });
      return;
    }
    if (!picked) return;
    const image = picked;
    if (imageProblem(words, image) !== null) {
      change({
        chosen: null,
        status: { kind: 'failed', say: (said) => imageProblem(said, image) ?? '' },
      });
      return;
    }
    change({ chosen: image, status: IDLE });
  };

  const save = async () => {
    const image = chosen;
    if (!image || avatarBusy(id) || !tools.online) return;
    changeAvatar(id, { status: { kind: 'uploading' } });
    try {
      const bytes = await imageBytes(image.uri);
      // The picker may not have said its size.
      const size = bytes.byteLength;
      if (sizeProblem(words, size) !== null) {
        settle({
          chosen: null,
          status: { kind: 'failed', say: (said) => sizeProblem(said, size) ?? '' },
        });
        return;
      }
      await uploadAvatar(tools.session, tools.send, bytes);
      tools.recheck();
      settle({ chosen: null, status: { kind: 'done', say: (said) => said.you.avatarSaved } });
    } catch (error) {
      heard(tools.recheck, error);
      const code = codeOf(error);
      // Only a server from before avatars has no upload route.
      const unsupported = error instanceof ApiError && error.status === 404;
      settle({
        // A refused file would only be refused again; anything else may work on a retry.
        ...((code === 'unsupported-image' || code === 'payload-too-large') && { chosen: null }),
        status: {
          kind: 'failed',
          say: (said) => (unsupported ? said.you.avatarUnsupported : accountMessage(said, error)),
        },
      });
    }
  };

  const remove = async () => {
    if (avatarBusy(id) || !tools.online) return;
    changeAvatar(id, { status: { kind: 'removing' } });
    try {
      await removeAvatar(securityApi(tools.session, tools.send));
      tools.recheck();
      settle({ status: { kind: 'done', say: (said) => said.you.avatarRemoved } });
    } catch (error) {
      heard(tools.recheck, error);
      settle({ status: { kind: 'failed', say: (said) => accountMessage(said, error) } });
    }
  };

  const state = chosen ? w.avatarPreviewing : account.avatar ? w.avatarPicture : w.avatarInitial;
  return (
    <SettingRow name={w.avatar} state={state} testID="row-avatar">
      <View style={styles.avatarLine}>
        <Avatar name={account.name} source={chosen?.uri ?? saved} size={72} />
        {chosen && (
          // Drawn out of sight to learn whether it draws, as the web decodes it first.
          <Image
            source={{ uri: chosen.uri }}
            style={styles.probe}
            onLoad={() => setDrawable(true)}
            onError={() =>
              change({
                chosen: null,
                status: { kind: 'failed', say: (said) => said.you.avatarDamaged },
              })
            }
          />
        )}
      </View>
      <Hint>{`${w.avatarExplanation} ${avatarFormats(words)}`}</Hint>
      {status.kind === 'uploading' && (
        <Text style={styles.working} accessibilityRole="progressbar">
          {w.avatarUploading}
        </Text>
      )}
      {status.kind === 'done' && <Notice testID="avatar-done">{status.say(words)}</Notice>}
      {status.kind === 'failed' && <Problem>{status.say(words)}</Problem>}
      <Offline tools={tools} />
      {chosen ? (
        <>
          <Button
            testID="avatar-save"
            label={w.avatarSave}
            busy={status.kind === 'uploading'}
            disabled={busy || !drawable || !tools.online}
            onPress={() => void save()}
          />
          <Button
            testID="avatar-cancel"
            quiet
            label={w.avatarCancel}
            disabled={busy}
            onPress={() => change({ chosen: null, status: IDLE })}
          />
        </>
      ) : (
        <>
          <Button
            testID="avatar-choose"
            quiet
            label={account.avatar ? w.avatarReplace : w.avatarChoose}
            disabled={busy}
            onPress={() => void choose()}
          />
          {account.avatar && (
            <Button
              testID="avatar-remove"
              quiet
              label={w.avatarRemove}
              busy={status.kind === 'removing'}
              disabled={busy || !tools.online}
              onPress={() => void remove()}
            />
          )}
        </>
      )}
    </SettingRow>
  );
}

/** False once the component has gone: an answer that comes after changes nothing shown. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

const useStyles = themed((colors) => ({
  avatar: {
    backgroundColor: colors.strong,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  initials: { color: colors.onStrong, fontWeight: '800' },
  avatarLine: { flexDirection: 'row', alignItems: 'center' },
  probe: { width: 1, height: 1, opacity: 0, position: 'absolute' },
  working: { color: colors.foreground, fontSize: 15, fontWeight: '700' },
}));
