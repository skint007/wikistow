import { PageId, SpaceId } from '@wikistow/client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import linux from '../../../../agents/guide/en/linux.md?raw';
import macos from '../../../../agents/guide/en/macos.md?raw';
import windows from '../../../../agents/guide/en/windows.md?raw';
import { installationQuery } from '../../../../api';
import { useT } from '../../../../i18n';
import { Markdown } from '../../../../page/markdown';
import { useClient } from '../../../../vault/store';

export const Route = createFileRoute('/_app/_vault/agents/guide')({ component: SetupGuide });

const SYSTEMS = [
  { system: 'linux', label: 'Linux', steps: linux },
  { system: 'macos', label: 'macOS', steps: macos },
  { system: 'windows', label: 'Windows', steps: windows },
] as const;

type System = (typeof SYSTEMS)[number]['system'];

/** The steps in each other language, `<language>/<system>.md`, loaded when shown. */
const TRANSLATED = import.meta.glob<string>(
  ['../../../../agents/guide/*/*.md', '!../../../../agents/guide/en/*.md'],
  { query: '?raw', import: 'default' },
);

/**
 * `system`'s steps in the language shown, with the language they're in:
 * `english` for English, or for a language without them or whose file
 * won't load, and null while they load.
 */
function useSteps(system: System, english: string): { text: string; lang: string } | null {
  const { i18n } = useT('routes');
  const language = i18n.language;
  const load = TRANSLATED[`../../../../agents/guide/${language}/${system}.md`];
  const { data, isError } = useQuery({
    queryKey: ['agents-guide', language, system],
    queryFn: () => load!(),
    enabled: load !== undefined,
    staleTime: Infinity,
  });
  if (!load || isError) return { text: english, lang: 'en' };
  return data === undefined ? null : { text: data, lang: language };
}

/**
 * The system this browser runs on, read fresh each visit; Linux for
 * anything else. Chromium says `Windows` or `macOS`, other browsers'
 * user agents `Windows NT` or `Macintosh`.
 */
const thisSystem = (): System => {
  const platform =
    (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ??
    navigator.userAgent;
  return /Win/.test(platform) ? 'windows' : /mac/i.test(platform) ? 'macos' : 'linux';
};

// The steps are read as a page body, which needs a page to name; there is none.
const NO_PAGE = { spaceId: SpaceId.parse('agents-guide'), pageId: PageId.parse('setup-guide') };

/**
 * How to set up a CLI agent, from nothing: install the CLI, enroll it,
 * hand it to an AI tool. Each system's steps are Markdown shipped with the
 * app (`agents/guide/<language>`), read by the page reader so their commands get its
 * copy button, with this server's address in place of `{{server}}`. The
 * Windows skill is written as ASCII, which it is: Windows PowerShell's
 * `utf8` starts the file with a byte order mark.
 */
function SetupGuide() {
  const { t } = useT('routes');
  const ctx = useClient();
  const [system, setSystem] = useState(thisSystem);
  const { data, isPending } = useQuery(installationQuery);
  // The server names its own origin: the desktop app's pages live at
  // `app://`, which the CLI can't reach (as in `EnrollCommand`).
  const server = data?.origin ?? (isPending ? null : location.origin);
  const { label, steps: english } = SYSTEMS.find((entry) => entry.system === system) ?? SYSTEMS[0];
  const steps = useSteps(system, english);

  return (
    <section className="h-full min-h-0 overflow-y-auto rounded-card bg-card shadow-card">
      <div className="mx-auto grid w-full max-w-[720px] gap-6 px-11 py-10 max-[899px]:px-[18px] max-[899px]:py-8">
        <header className="grid gap-1">
          <nav aria-label={t('agentsGuide.breadcrumb')} className="flex items-center gap-1 text-sm">
            <Link to="/agents" className="quiet-link">
              {t('agentsGuide.agents')}
            </Link>
            <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
            <span aria-current="page" className="text-muted-foreground">
              {t('agentsGuide.here')}
            </span>
          </nav>
          <h1 className="text-[32px] leading-tight font-extrabold">{t('agentsGuide.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('agentsGuide.time')}</p>
        </header>
        <div className="grid gap-2 rounded-control bg-muted p-4 text-sm">
          <h2 className="font-bold">{t('agentsGuide.needTitle')}</h2>
          <ul className="grid list-disc gap-1 pl-5">
            <li>{t('agentsGuide.needComputer')}</li>
            <li>{t('agentsGuide.needSignIn')}</li>
            <li>{t('agentsGuide.needFolders')}</li>
          </ul>
        </div>
        <div role="group" aria-label={t('agentsGuide.system')} className="flex flex-wrap gap-1">
          {SYSTEMS.map((entry) => (
            <Button
              key={entry.system}
              size="sm"
              variant={entry.system === system ? 'secondary' : 'ghost'}
              aria-pressed={entry.system === system}
              onClick={() => setSystem(entry.system)}
            >
              {entry.label}
            </Button>
          ))}
        </div>
        {server && steps !== null && (
          <>
            <article
              aria-label={t('agentsGuide.stepsFor', { system: label })}
              lang={steps.lang}
              // A long command scrolls in its block, not the page with it.
              className="min-w-0 [&_.page-body>h2:first-child]:mt-0"
            >
              <Markdown
                source={steps.text.replaceAll('{{server}}', server)}
                attachments={{ ctx, page: NO_PAGE, audience: 'published', attachments: [] }}
                pages={null}
                links={new Map()}
                editing={null}
              />
            </article>
            {/* The same on every system (ADR 0014, decision 10). */}
            <div className="grid gap-2 rounded-control bg-muted p-4 text-sm">
              <h2 className="font-bold">{t('agentsGuide.commentsTitle')}</h2>
              <p>{t('agentsGuide.commentsWhat')}</p>
              <p>{t('agentsGuide.commentsTrust')}</p>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
