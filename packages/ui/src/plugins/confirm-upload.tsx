import type { ClientContext } from '@wikistow/client';
import type { ShownVisibility } from '@wikistow/client/workshop';
import type { pluginRoutes } from '@wikistow/contracts';
import { platformWarnings } from '@wikistow/plugin-sdk/manifest';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { Picker } from '@/components/ui/picker';
import { useAppPlugins } from './app-plugins';
import { Warning } from './devices';
import { libraryQuery, libraryRequest, privatePluginsQuery, type PluginUpload } from './library';
import { Approval } from './approval';
import { useT } from '../i18n';

type Visibility = pluginRoutes.PluginVisibility;

/** Who a library plugin is listed to, as its owner chooses: everyone on the server, or only them. */
export const visibilities = (t: TFunction<'plugins'>) =>
  [
    { value: 'shared', label: t('upload.shared') },
    { value: 'private', label: t('upload.onlyMe') },
  ] as const;

/**
 * Confirm uploading a plugin to the library (ADR 0004), whichever way it
 * is uploaded: the approval dialog for its version, as an update of the
 * one installed if there is one, with the choice of Shared or Only me,
 * and a warning where its devices contradict its code (`platformWarnings`).
 * Uploading installs it for the person, so confirming does both:
 * `onUpload` runs `uploadAndInstall` and says how it went. It is given who
 * sees the plugin as shown here, and whether the person chose it, which
 * settles what is sent (`uploadVersion`).
 */
export function ConfirmUpload({
  ctx,
  upload,
  verb = 'upload',
  onDone,
  onUpload,
}: {
  ctx: ClientContext;
  upload: PluginUpload | null;
  /** What confirming says it does, such as Publish in the workshop. */
  verb?: 'upload' | 'publish';
  onDone: () => void;
  onUpload: (upload: PluginUpload, shown: ShownVisibility) => Promise<void>;
}) {
  const { t } = useT('plugins');
  const { store: pluginStore } = useAppPlugins();
  const { data: library } = useQuery(libraryQuery(ctx));
  const { data: onlyMe } = useQuery(privatePluginsQuery);
  // The person's choice for this upload; until they make one, the plugin's own.
  const [choice, setChoice] = useState<{ upload: PluginUpload; visibility: Visibility } | null>(
    null,
  );
  const id = upload?.manifest.id;
  // Shared until the server says, as on one without the route (from before
  // ADR 0004). What it has is checked again as the upload goes.
  const chosen = choice !== null && choice.upload === upload;
  const visibility = chosen ? choice.visibility : id && onlyMe?.has(id) ? 'private' : 'shared';
  const approved = pluginStore.approvals().find((each) => each.id === id);
  const installed = library
    ?.find((plugin) => plugin.id === id)
    ?.versions.find((version) => version.hash === approved?.hash)?.manifest;
  const candidate = upload && {
    ...upload,
    ...libraryRequest(upload, installed && approved?.hash !== upload.hash ? installed : null),
  };
  const warnings = upload
    ? platformWarnings(upload.manifest, new Map(upload.files.map(({ path, data }) => [path, data])))
    : [];
  return (
    <Approval
      candidate={candidate}
      verb={verb}
      onDone={onDone}
      onApprove={(agreed) => onUpload(agreed, { visibility, chosen })}
    >
      {warnings.map((warning) => (
        <Warning key={warning}>{warning}</Warning>
      ))}
      <Picker
        label={t('upload.whoSees')}
        className="w-auto justify-self-start"
        value={visibility}
        options={visibilities(t)}
        // Picking the one shown is choosing it: what is shown may be out of date.
        repick
        onChange={(picked) => upload && setChoice({ upload, visibility: picked })}
      />
      <p>
        {visibility === 'shared' ? t('upload.sharedNote') : t('upload.onlyMeNote')}{' '}
        {t('upload.plainText')}
      </p>
      <p>{t('upload.installs', { id })}</p>
    </Approval>
  );
}
