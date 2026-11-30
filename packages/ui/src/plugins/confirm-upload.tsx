import type { ClientContext } from '@wikistow/client';
import type { pluginRoutes } from '@wikistow/contracts';
import { platformWarnings } from '@wikistow/plugin-sdk/manifest';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Picker } from '@/components/ui/picker';
import { useAppPlugins } from './app-plugins';
import { Warning } from './devices';
import { libraryQuery, libraryRequest, privatePluginsQuery, type PluginUpload } from './library';
import { Approval } from './approval';

type Visibility = pluginRoutes.PluginVisibility;

/** Who a library plugin is listed to, as its owner chooses: everyone on the server, or only them. */
export const VISIBILITY = [
  { value: 'shared', label: 'Shared' },
  { value: 'private', label: 'Only me' },
] as const;

/**
 * Confirm uploading a plugin to the library (ADR 0004), whichever way it
 * is uploaded: the approval dialog for its version, as an update of the
 * one installed if there is one, with the choice of Shared or Only me,
 * and a warning where its devices contradict its code (`platformWarnings`).
 * Uploading installs it for the person, so confirming does both:
 * `onUpload` runs `uploadAndInstall` and says how it went. `visibility` is
 * left out unless it changes, so a server from before ADR 0004, which
 * refuses the field, still takes the upload.
 */
export function ConfirmUpload({
  ctx,
  upload,
  verb = 'Upload',
  onDone,
  onUpload,
}: {
  ctx: ClientContext;
  upload: PluginUpload | null;
  /** What confirming says it does, such as Publish in the workshop. */
  verb?: string;
  onDone: () => void;
  onUpload: (upload: PluginUpload, visibility: Visibility | undefined) => Promise<void>;
}) {
  const { store: pluginStore } = useAppPlugins();
  const { data: library } = useQuery(libraryQuery(ctx));
  const { data: onlyMe, isError } = useQuery(privatePluginsQuery);
  // The person's choice for this upload; until they make one, the plugin's own.
  const [choice, setChoice] = useState<{ upload: PluginUpload; visibility: Visibility } | null>(
    null,
  );
  const id = upload?.manifest.id;
  // Unknown until the server says, and what is shown is then always sent.
  // A server without the route (from before ADR 0004) has no Only me.
  const known = onlyMe ?? (isError ? new Set<string>() : null);
  const current = known && (id && known.has(id) ? 'private' : 'shared');
  const visibility = choice && choice.upload === upload ? choice.visibility : (current ?? 'shared');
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
      onApprove={(chosen) => onUpload(chosen, visibility === current ? undefined : visibility)}
    >
      {warnings.map((warning) => (
        <Warning key={warning}>{warning}</Warning>
      ))}
      <Picker
        label="Who sees it"
        className="w-auto justify-self-start"
        value={visibility}
        options={VISIBILITY}
        onChange={(chosen) => upload && setChoice({ upload, visibility: chosen })}
      />
      <p>
        {visibility === 'shared'
          ? 'Everyone on this server can see it in the library and install it.'
          : 'Only you see it in the library. Anyone who already installed it keeps it and its updates.'}{' '}
        Its files are plain text on the server.
      </p>
      <p>
        This installs it for you, on all your devices. Only the account that first uploaded {id} can
        add versions of it.
      </p>
    </Approval>
  );
}
