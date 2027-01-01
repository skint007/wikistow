// Administration → Settings (#1267), as the web's admin Settings page:
// whether anyone can create an account, the AI provider people's
// assistants use, and outgoing mail. Fields the server's environment sets
// are read-only; secrets are write-only.
import { useQueryClient } from '@tanstack/react-query';
import { adminRoutes, type aiRoutes } from '@wikistow/contracts';
import { modelsMatching, modelsRequest, ModelListing } from '@wikistow/client/ai-models';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import {
  aiFailure,
  aiForm,
  countOf,
  mailForm,
  portOf,
  adminMessage,
  secretFrom,
  secretValue,
  urlInvalid,
  type Ai,
  type Mail,
  type Secret,
  type SmtpSecurity,
} from '../admin';
import { shown } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled } from '../words';
import {
  AdminLoaded,
  AdminScreen,
  Card,
  Choices,
  FromEnvironment,
  SecretField,
  usePartStyles,
  useAdminAction,
  useAdminApi,
  useAdminQuery,
  useAdminRunner,
  type AdminRunner,
} from './admin-parts';
import { Button, Problem } from './parts';
import { SmallButton } from './sharing-parts';
import { Hint, LabelledField } from './settings-parts';
import { reloaded } from './PagesTab';
import { aiProvider } from '../ai-provider';
import type { YouTools } from './YouTab';

const AI_VARIABLES: Record<Ai['environment'][number], string> = {
  style: 'AI_API_STYLE',
  baseUrl: 'AI_BASE_URL',
  apiKey: 'AI_API_KEY',
  model: 'AI_MODEL',
  maxOutputTokens: 'AI_MAX_OUTPUT_TOKENS',
  requestsPerMinute: 'AI_REQUESTS_PER_MINUTE',
};

const BASE_URLS: Record<aiRoutes.AiStyle, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
};

export function AdminSettingsScreen({ tools }: { tools: YouTools }) {
  return (
    <AdminScreen testID="admin-settings-screen">{() => <Settings tools={tools} />}</AdminScreen>
  );
}

function Settings({ tools }: { tools: YouTools }) {
  const api = useAdminApi(tools);
  const settings = useAdminQuery(tools, ['settings'], () => api.call(adminRoutes.getSettings));
  const ai = useAdminQuery(tools, ['ai-settings'], () => api.call(adminRoutes.getAiSettings));
  const mail = useAdminQuery(tools, ['mail-settings'], () => api.call(adminRoutes.getMailSettings));
  // The cards' changes, one at a time, behind one sign-in prompt.
  const runner = useAdminRunner(tools);
  return (
    <>
      <AdminLoaded tools={tools} query={settings}>
        {({ publicRegistration }) => (
          <Registration tools={tools} runner={runner} open={publicRegistration} />
        )}
      </AdminLoaded>
      <AdminLoaded tools={tools} query={ai}>
        {(loaded) => <AiSettings tools={tools} runner={runner} ai={loaded} />}
      </AdminLoaded>
      <AdminLoaded tools={tools} query={mail}>
        {(loaded) => <MailSettings tools={tools} runner={runner} mail={loaded} />}
      </AdminLoaded>
      {runner.prompt}
    </>
  );
}

function Registration({
  tools,
  runner,
  open,
}: {
  tools: YouTools;
  runner: AdminRunner;
  open: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const w = tools.words.admin;
  const api = useAdminApi(tools);
  const queries = useQueryClient();
  const { busy, run, message } = useAdminAction(tools, runner);
  const change = (next: boolean) =>
    void run(
      async () => {
        const saved = await api.call(adminRoutes.updateSettings, {
          body: { publicRegistration: next },
        });
        queries.setQueryData(['admin', 'settings'], saved);
        return null;
      },
      () => queries.invalidateQueries({ queryKey: ['admin', 'settings'] }),
    );
  return (
    <Card title={w.registrationTitle} note={w.registrationDescription} testID="admin-registration">
      <View style={styles.switchRow}>
        <Text style={styles.switchLabel}>{w.registrationLabel}</Text>
        <Switch
          testID="admin-registration-switch"
          accessibilityLabel={w.registrationLabel}
          value={open}
          disabled={busy}
          onValueChange={change}
          trackColor={{ true: colors.primary, false: colors.border }}
        />
      </View>
      {message}
    </Card>
  );
}

/**
 * The AI provider, as the web's `AiSettingsCard`. Save and Check
 * connection use what the form holds now. The Model field lists the
 * provider's models (#1376) once focused, or on Refresh, for the style,
 * base URL and key the form holds; any name can still be typed.
 */
function AiSettings({ tools, runner, ai }: { tools: YouTools; runner: AdminRunner; ai: Ai }) {
  const parts = usePartStyles();
  const w = tools.words.admin;
  const api = useAdminApi(tools);
  const queries = useQueryClient();
  const { busy, working, run, message } = useAdminAction(tools, runner);
  const fixed = (field: Ai['environment'][number]) => ai.environment.includes(field);
  const [style, setStyle] = useState(ai.style);
  const [baseUrl, setBaseUrl] = useState(ai.baseUrl ?? '');
  const [apiKey, setApiKey] = useState<Secret>(secretFrom(ai.apiKeySaved));
  const [model, setModel] = useState(ai.model ?? '');
  // What the list is filtered by: what is typed, not the model saved, until typing starts.
  const [filter, setFilter] = useState('');
  const [maxOutputTokens, setMaxOutputTokens] = useState(String(ai.maxOutputTokens ?? ''));
  const [requestsPerMinute, setRequestsPerMinute] = useState(String(ai.requestsPerMinute ?? ''));
  const badUrl = urlInvalid(baseUrl);
  const tokens = countOf(maxOutputTokens);
  const perMinute = countOf(requestsPerMinute);
  const invalid = badUrl || tokens === undefined || perMinute === undefined;
  const form = () => aiForm({ style, baseUrl, apiKey, model, maxOutputTokens, requestsPerMinute });
  // The provider's models, for the values the form holds when they were asked for (#1376):
  // a listing of its own after each save, which may have replaced the saved key.
  const saves = useSyncExternalStore(aiSaves.subscribe, aiSaves.count);
  const listing = useMemo(() => {
    void saves;
    return new ModelListing();
  }, [saves]);
  const modelsAsked = modelsRequest(
    { style, baseUrl, apiKey: secretValue(apiKey) },
    { style: fixed('style'), baseUrl: fixed('baseUrl') },
  );
  // Outside the screen's turns, so Save and Check go on meanwhile, behind the one prompt.
  const listModels = (again = false) => {
    if (!modelsAsked || !runner.alive()) return;
    void listing.list(
      modelsAsked,
      (body) => runner.reauth(() => api.call(adminRoutes.listAiModels, { body })),
      { again },
    );
  };

  const save = () => {
    if (busy) return;
    // The provider may change from now until the save settles, however many times its
    // work goes (a sign-in prompt sends it again): the assistant sends nothing
    // meanwhile, and a reply running stops before its next request (#1422).
    const ended = aiProvider.begin();
    void run(
      async () => {
        // A save may replace the saved key, whatever comes of it, an answer lost
        // included: lists fetched before it or while it goes, on every screen, go.
        aiSaves.saved();
        // Not before the assistant's model requests under way are answered or given up,
        // so none reaches the new provider (#1422).
        await aiProvider.settled();
        let saved;
        try {
          saved = await api.call(adminRoutes.updateAiSettings, { body: form() });
        } finally {
          aiSaves.saved();
        }
        queries.setQueryData(['admin', 'ai-settings'], saved);
        setApiKey(secretFrom(saved.apiKeySaved));
        return w.aiSaved;
      },
      // What the rest of the app shows, the assistant and its row under You (#1274),
      // read again whatever came of it: an answer lost may hide a change that landed.
      () => {
        ended();
        return reloaded(queries, ['ai-status']);
      },
      'save',
    ).finally(ended);
  };
  const check = () =>
    void run(
      async () => {
        const result = await api.call(adminRoutes.checkAi, { body: form() });
        return result.ok ? w.aiConnected : { problem: aiFailure(w, result.code, result.detail) };
      },
      undefined,
      'check',
    );

  return (
    <Card title={w.aiTitle} note={ai.enabled ? w.aiOn : w.aiOff} testID="admin-ai">
      {fixed('style') ? (
        <FromEnvironment tools={tools} label={w.aiStyle} variable={AI_VARIABLES.style} />
      ) : (
        <Choices
          testID="ai-style"
          label={w.aiStyle}
          value={style}
          options={[
            { value: 'openai', label: w.aiOpenai },
            { value: 'anthropic', label: 'Anthropic' },
          ]}
          onChange={setStyle}
          disabled={busy}
        />
      )}
      {fixed('baseUrl') ? (
        <FromEnvironment tools={tools} label={w.aiBaseUrl} variable={AI_VARIABLES.baseUrl} />
      ) : (
        <LabelledField
          testID="ai-base-url"
          label={w.aiBaseUrl}
          value={baseUrl}
          onChangeText={setBaseUrl}
          placeholder={BASE_URLS[style ?? 'openai']}
          keyboardType="url"
          editable={!busy}
          problem={badUrl ? w.aiUrlInvalid : null}
        />
      )}
      {fixed('apiKey') ? (
        <FromEnvironment tools={tools} label={w.aiApiKey} variable={AI_VARIABLES.apiKey} />
      ) : (
        <SecretField
          tools={tools}
          testID="ai-api-key"
          label={w.aiApiKey}
          saved={ai.apiKeySaved}
          value={apiKey}
          onChange={setApiKey}
          disabled={busy}
        />
      )}
      {fixed('model') ? (
        <FromEnvironment tools={tools} label={w.aiModel} variable={AI_VARIABLES.model} />
      ) : (
        <View style={parts.field}>
          <LabelledField
            testID="ai-model"
            label={w.aiModel}
            value={model}
            onChangeText={(typed) => {
              setModel(typed);
              setFilter(typed);
            }}
            onFocus={() => {
              // Every model again on focus, as the web's combobox: what is typed filters.
              setFilter('');
              listModels();
            }}
            editable={!busy}
          />
          <ModelList
            tools={tools}
            request={modelsAsked}
            badUrl={badUrl}
            listing={listing}
            model={model}
            filter={filter}
            onModel={(picked) => {
              setModel(picked);
              setFilter('');
            }}
            onRefresh={() => listModels(true)}
            disabled={busy}
          />
          <Hint>{w.aiToolCalls}</Hint>
        </View>
      )}
      {fixed('maxOutputTokens') ? (
        <FromEnvironment
          tools={tools}
          label={w.aiLongestReply}
          variable={AI_VARIABLES.maxOutputTokens}
        />
      ) : (
        <LabelledField
          testID="ai-tokens"
          label={w.aiLongestReplyTokens}
          value={maxOutputTokens}
          onChangeText={setMaxOutputTokens}
          placeholder="4096"
          keyboardType="number-pad"
          editable={!busy}
          problem={tokens === undefined ? w.aiWholeNumber : null}
        />
      )}
      {fixed('requestsPerMinute') ? (
        <FromEnvironment
          tools={tools}
          label={w.aiPerMinute}
          variable={AI_VARIABLES.requestsPerMinute}
        />
      ) : (
        <LabelledField
          testID="ai-per-minute"
          label={w.aiPerMinutePerson}
          value={requestsPerMinute}
          onChangeText={setRequestsPerMinute}
          placeholder="30"
          keyboardType="number-pad"
          editable={!busy}
          problem={perMinute === undefined ? w.aiWholeNumber : null}
        />
      )}
      {message}
      <View style={parts.buttons}>
        <Button
          testID="ai-save"
          label={w.aiSave}
          busy={working === 'save'}
          disabled={busy || invalid || ai.environment.length === AI_FIELDS}
          onPress={save}
        />
        <Button
          testID="ai-check"
          quiet
          label={w.aiCheck}
          busy={working === 'check'}
          disabled={busy || invalid}
          onPress={check}
        />
      </View>
    </Card>
  );
}

/**
 * How many times the AI settings were saved while the app runs: the
 * provider's models listed before a save, on this screen or one drawn
 * since, are never shown after it, as the saved key may have changed.
 */
const aiSaves = (() => {
  let count = 0;
  const listeners = new Set<() => void>();
  return {
    count: () => count,
    saved: () => {
      count += 1;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();

/** How many of the provider's models show under the field at once. */
const MODELS_SHOWN = 8;

/**
 * Under the Model field: what the lookup is doing, and the provider's
 * models that match what is typed, to pick one; only those listed for the
 * values the form holds now (`ModelListing.for`).
 */
function ModelList({
  tools,
  request,
  badUrl,
  listing,
  model,
  filter,
  onModel,
  onRefresh,
  disabled,
}: {
  tools: YouTools;
  request: ReturnType<typeof modelsRequest>;
  badUrl: boolean;
  listing: ModelListing;
  model: string;
  filter: string;
  onModel: (model: string) => void;
  onRefresh: () => void;
  disabled: boolean;
}) {
  const styles = useStyles();
  const colors = useColors();
  const w = tools.words.aiModels;
  const listed = useSyncExternalStore(listing.subscribe, () => listing.for(request));
  const matching = listed.models ? modelsMatching(listed.models, filter, MODELS_SHOWN) : null;
  return (
    <View style={styles.models} testID="ai-models">
      <View style={styles.modelsHead}>
        <View style={styles.grow}>
          {listed.pending ? (
            <Hint testID="ai-models-status">{w.getting}</Hint>
          ) : listed.reason !== null ? (
            <Problem>{`${listed.reason} ${w.typeModel}`}</Problem>
          ) : listed.error ? (
            <Problem>{adminMessage(tools.words, listed.error)}</Problem>
          ) : !request && !badUrl ? (
            <Hint testID="ai-models-status">{w.chooseToList}</Hint>
          ) : matching && listed.models ? (
            <Hint testID="ai-models-status">
              {matching.matched === null
                ? filled(w.count, { count: String(listed.models.length) })
                : filled(w.matched, {
                    matched: String(matching.matched),
                    count: String(listed.models.length),
                  })}
            </Hint>
          ) : null}
        </View>
        <SmallButton
          testID="ai-models-refresh"
          label={w.refresh}
          disabled={!request || listed.pending}
          onPress={onRefresh}
        />
      </View>
      {matching?.shown.map((each) => {
        const chosen = each.id === model.trim();
        return (
          <Pressable
            key={each.id}
            testID={`ai-model-${each.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected: chosen, disabled }}
            disabled={disabled}
            onPress={() => onModel(each.id)}
            style={({ pressed }) => [styles.modelRow, pressed && { backgroundColor: colors.card }]}
          >
            <Text style={[styles.modelName, chosen && { color: colors.primary }]}>
              {`${chosen ? '✓ ' : ''}${shown(each.name || each.id)}`}
            </Text>
            {each.name && each.name !== each.id ? (
              <Text style={styles.modelId}>{each.id}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const AI_FIELDS = Object.keys(AI_VARIABLES).length;
const MAIL_FIELDS = adminRoutes.MailField.options.length;

/**
 * Outgoing mail, as the web's mail card. Fields the server's environment
 * sets are read-only. The password is write-only: a saved one shows as
 * Saved. Save and Send test email both use what the form holds now.
 */
function MailSettings({
  tools,
  runner,
  mail,
}: {
  tools: YouTools;
  runner: AdminRunner;
  mail: Mail;
}) {
  const parts = usePartStyles();
  const w = tools.words.admin;
  const api = useAdminApi(tools);
  const queries = useQueryClient();
  const { busy, working, run, message } = useAdminAction(tools, runner);
  const fixed = (field: Mail['environment'][number]) => mail.environment.includes(field);
  const [host, setHost] = useState(mail.host ?? '');
  const [port, setPort] = useState(String(mail.port ?? 587));
  const [security, setSecurity] = useState<SmtpSecurity>(mail.security ?? 'starttls');
  const [username, setUsername] = useState(mail.username ?? '');
  const [password, setPassword] = useState<Secret>(secretFrom(mail.passwordSaved));
  const [from, setFrom] = useState(mail.from ?? '');
  const portInvalid = portOf(port) === undefined;
  const form = () => mailForm({ host, port, security, username, password, from });

  const save = () =>
    void run(
      async () => {
        const saved = await api.call(adminRoutes.updateMailSettings, { body: form() });
        queries.setQueryData(['admin', 'mail-settings'], saved);
        setPassword(secretFrom(saved.passwordSaved));
        return w.saved;
      },
      undefined,
      'save',
    );
  const test = () =>
    void run(
      async () => {
        const { sentTo } = await api.call(adminRoutes.sendTestMail, { body: form() });
        return filled(w.testSent, { to: shown(sentTo) });
      },
      undefined,
      'test',
    );

  return (
    <Card title={w.mailTitle} note={mail.ready ? w.mailReady : w.mailNotReady} testID="admin-mail">
      {fixed('host') ? (
        // SMTP_URL sets the whole connection.
        <FromEnvironment tools={tools} label={w.connection} variable="SMTP_URL" />
      ) : (
        <>
          <LabelledField
            testID="mail-host"
            label={w.smtpServer}
            value={host}
            onChangeText={setHost}
            placeholder="smtp.example.com"
            keyboardType="url"
            editable={!busy}
          />
          <LabelledField
            testID="mail-port"
            label={w.port}
            value={port}
            onChangeText={setPort}
            keyboardType="number-pad"
            editable={!busy}
            problem={portInvalid ? w.portInvalid : null}
          />
          <Choices
            testID="mail-security"
            label={w.security}
            value={security}
            options={[
              { value: 'starttls', label: 'STARTTLS' },
              { value: 'tls', label: 'TLS' },
              { value: 'none', label: w.securityNone },
            ]}
            onChange={setSecurity}
            disabled={busy}
          />
          <Hint>{w.securityHint}</Hint>
          <LabelledField
            testID="mail-username"
            label={w.username}
            value={username}
            onChangeText={setUsername}
            autoComplete="off"
            textContentType="none"
            importantForAutofill="no"
            editable={!busy}
          />
          <SecretField
            tools={tools}
            testID="mail-password"
            label={w.password}
            saved={mail.passwordSaved}
            value={password}
            onChange={setPassword}
            disabled={busy}
          />
        </>
      )}
      {fixed('from') ? (
        <FromEnvironment tools={tools} label={w.from} variable="SMTP_FROM" />
      ) : (
        <LabelledField
          testID="mail-from"
          label={w.from}
          value={from}
          onChangeText={setFrom}
          placeholder="WikiStow <wiki@example.com>"
          editable={!busy}
        />
      )}
      {message}
      <View style={parts.buttons}>
        <Button
          testID="mail-save"
          label={w.save}
          busy={working === 'save'}
          disabled={busy || portInvalid || mail.environment.length === MAIL_FIELDS}
          onPress={save}
        />
        <Button
          testID="mail-test"
          quiet
          label={w.sendTest}
          busy={working === 'test'}
          disabled={busy || portInvalid}
          onPress={test}
        />
      </View>
    </Card>
  );
}

const useStyles = themed((colors) => ({
  models: { gap: 4 },
  modelsHead: { flexDirection: 'row', alignItems: 'center', gap: space.small },
  grow: { flex: 1 },
  modelRow: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: space.small,
    borderRadius: 8,
  },
  modelName: { fontSize: 15, color: colors.foreground },
  modelId: { fontSize: 12, color: colors.muted },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
  switchLabel: { flex: 1, fontSize: 15, color: colors.foreground },
}));
