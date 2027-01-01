import {
  dailyNotesSource,
  firstWords,
  goOn,
  todaysNote,
  type ClientContext,
  type DailyPage,
  type PageId,
  type SpaceId,
  type TodaysNote as Answer,
  type TodaysNoteAsked,
} from '@wikistow/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CalendarDays } from 'lucide-react';
import {
  createContext,
  use,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { submitData } from '@/components/form/submit';
import { plainText } from '@/components/name';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ago } from '../agents/model';
import { meQuery } from '../api';
import { runCommand } from '../commands/command';
import { openTodaysNote, requirementsHere } from '../commands/ui-commands';
import { connection, useOffline } from '../data/connection';
import { contentChanged } from '../data/content-changed';
import { dailyNotesTurn } from '../data/kept-store';
import { pageChange, pageWriter, queueQuery } from '../data/offline-changes';
import { useRevisionQuery } from '../data/trust-now';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { showNotice, whileUnderway } from '../page/undo-notice';
import { shellText } from '../lib/shell-text';
import { useVault, vaultStore } from '../vault/store';
import { DailyNotesForm } from './form';
import { onReplacedKeys } from '../vault/replaced';

type Question = Exclude<Answer, { kind: 'open' }> | { kind: 'failed'; error: string };
/** A question shown, for the session and the press it came of. */
type Asking = { ctx: ClientContext; asked: TodaysNoteAsked; question: Question };

type Today = {
  /** Open today's note, or make it, or ask what is needed first. */
  openToday: () => void;
  /** While it is looked for. */
  busy: boolean;
};
const TodayContext = createContext<Today>({ openToday: () => {}, busy: false });

/** Today's note, for the sidebar's button and the palette's command. */
export const useTodaysNote = () => use(TodayContext);

/**
 * Around the app: what opens today's note (#1734), and the dialogs that ask
 * what it needs first. The rule itself is the client's (`todaysNote`), and
 * runs again with each answer. `onOpen` hears of one opened, to close the
 * phone's drawer, which stays while it is looked for.
 */
export function TodaysNote({ onOpen, children }: { onOpen: () => void; children: ReactNode }) {
  const vault = useVault();
  const ctx = vault.status === 'unlocked' ? vault.ctx : null;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [busyIn, setBusyIn] = useState<ClientContext | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Pressed again while it is looked for, nothing more is: at once, not as drawn.
  const running = useRef<ClientContext | null>(null);

  const open = useCallback(
    async (spaceId: SpaceId, pageId: PageId, made = false) => {
      setAsking(null);
      onOpen();
      await navigate({
        to: '/s/$spaceId/p/$pageId',
        params: { spaceId, pageId },
        search: made ? { view: 'draft' } : {},
      });
    },
    [navigate, onOpen],
  );

  const run = useCallback(
    async (asked: TodaysNoteAsked) => {
      const now = vaultStore.get();
      if (now.status !== 'unlocked' || running.current === now.ctx) return;
      const session = now.ctx;
      running.current = session;
      setBusyIn(session);
      const current = () => {
        const later = vaultStore.get();
        return later.status === 'unlocked' && later.ctx === session;
      };
      try {
        const looking = todaysNote(
          dailyNotesSource(session, {
            writer: pageWriter(session),
            isOnline: () => connection.get().online && !onReplacedKeys(session),
            turn: dailyNotesTurn,
            me: queryClient.getQueryData(meQuery.queryKey)?.account.name ?? '',
          }),
          asked,
        );
        // Made first, then given its template's files: a reload waits for both.
        whileUnderway(looking);
        const found = await looking;
        if (!current()) return;
        if (found.kind !== 'open') return setAsking({ ctx: session, asked, question: found });
        const { spaceId, pageId, made, filesLeft } = found;
        // Its tree lists it, whether or not that space is the one shown.
        if (made) void contentChanged(queryClient, session, { spaceId });
        await open(spaceId, pageId, made);
        if (filesLeft) {
          showNotice({ ctx: session, message: shellText('daily.filesLeft'), failed: true });
        }
      } catch (error) {
        if (!current()) return;
        const question = { kind: 'failed', error: errorMessage(error) } as const;
        setAsking({ ctx: session, asked, question });
      } finally {
        if (running.current === session) {
          running.current = null;
          setBusyIn(null);
        }
      }
    },
    [open, queryClient],
  );

  const value = useMemo<Today>(
    () => ({
      // The day is taken as it is pressed, never before: the app may have
      // been open since yesterday.
      openToday: () => void run({ now: new Date() }),
      busy: ctx !== null && busyIn === ctx,
    }),
    [run, ctx, busyIn],
  );
  return (
    <TodayContext value={value}>
      {children}
      {ctx && (
        <Dialog
          open={asking?.ctx === ctx}
          onOpenChange={(next) => !next && !value.busy && setAsking(null)}
        >
          <DialogContent className="grid gap-4">
            {asking?.ctx === ctx && (
              <Ask
                asking={asking}
                busy={value.busy}
                run={(asked) => void run(asked)}
                ask={(question) => setAsking({ ...asking, question })}
                open={(spaceId, pageId) => void open(spaceId, pageId)}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
    </TodayContext>
  );
}

/** The sidebar's button: full width under New page, in every space, as the note has a folder of its own. */
export function TodaysNoteButton() {
  const { t } = useT('shell');
  const { openToday, busy } = useTodaysNote();
  return (
    <Button
      variant="secondary"
      className="rounded-control"
      // Kept enabled, so it keeps focus: a press meanwhile does nothing.
      aria-disabled={busy}
      aria-busy={busy}
      onClick={() =>
        void runCommand(openTodaysNote, {}, { satisfies: requirementsHere(), openToday })
      }
    >
      <CalendarDays strokeWidth={1.75} /> {t('daily.today')}
    </Button>
  );
}

/** What a question says, and what answers it. */
export function Ask({
  asking: { ctx, asked, question },
  busy,
  run,
  ask,
  open,
}: {
  asking: Asking;
  busy: boolean;
  run: (asked: TodaysNoteAsked) => void;
  ask: (question: Question) => void;
  open: (spaceId: SpaceId, pageId: PageId) => void;
}) {
  const { t } = useT('shell');
  const offline = useOffline();
  const again = (
    <Button variant="outline" disabled={busy} onClick={() => run(goOn(asked, new Date()))}>
      {t('daily.tryAgain')}
    </Button>
  );
  switch (question.kind) {
    case 'set-up':
      return (
        <>
          <Heading
            title={t('daily.setUp.title')}
            description={
              question.why === 'first' ? t('daily.setUp.first') : t(`daily.setUp.${question.why}`)
            }
          />
          <DailyNotesForm
            // Afresh for each reason: one may follow another, its choice gone too.
            key={question.why}
            ctx={ctx}
            templateGone={question.why === 'template-gone'}
            submit={t('daily.setUp.save')}
            // The day as it is now: this may have stood open past midnight.
            onSaved={() => run({ now: new Date() })}
          />
        </>
      );
    case 'fill':
      return (
        <>
          <Heading
            title={t('daily.fill.title', { day: question.day })}
            description={t('daily.fill.description')}
          />
          <Fill
            fields={question.fields}
            busy={busy}
            onFilled={(values) => run({ ...asked, asked: values })}
          />
        </>
      );
    case 'choose':
      return (
        <>
          <Heading
            title={t('daily.choose.title', { day: question.day })}
            description={t('daily.choose.description')}
          />
          <ul className="grid gap-2">
            {question.pages.map((page) => (
              <li key={page.id}>
                <NoteChoice
                  ctx={ctx}
                  spaceId={question.spaceId}
                  page={page}
                  onOpen={() => open(question.spaceId, page.id)}
                />
              </li>
            ))}
          </ul>
        </>
      );
    case 'unsure':
      return (
        <>
          <Heading
            title={t('daily.unsure.title')}
            description={
              question.why === 'unreadable'
                ? t('daily.unsure.unreadable', { count: question.count })
                : question.why === 'not-kept'
                  ? t('daily.unsure.notKept', { count: question.count })
                  : t(`daily.unsure.${question.why}`)
            }
          />
          <DialogFooter>
            {again}
            <Button disabled={busy} onClick={() => run(goOn(asked, new Date(), { unsure: true }))}>
              {t('daily.unsure.make')}
            </Button>
          </DialogFooter>
        </>
      );
    case 'no-template':
      return (
        <>
          <Heading
            title={t('daily.noTemplate.title')}
            description={
              question.why === 'unread' && offline
                ? t('daily.noTemplate.offline')
                : t(`daily.noTemplate.${question.why}`)
            }
          />
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => ask({ kind: 'set-up', why: 'first' })}
            >
              {t('daily.noTemplate.another')}
            </Button>
            <Button disabled={busy} onClick={() => run(goOn(asked, new Date(), { empty: true }))}>
              {t('daily.noTemplate.without')}
            </Button>
          </DialogFooter>
        </>
      );
    case 'unread':
    case 'failed':
      return (
        <>
          <Heading
            title={t('daily.unread.title')}
            description={
              question.kind === 'failed'
                ? question.error
                : offline
                  ? t('daily.unread.offline')
                  : t('daily.unread.online')
            }
          />
          <DialogFooter>{again}</DialogFooter>
        </>
      );
  }
}

const Heading = ({ title, description }: { title: string; description: string }) => (
  <DialogHeader>
    <DialogTitle>{title}</DialogTitle>
    <DialogDescription>{description}</DialogDescription>
  </DialogHeader>
);

/** The fields the template asks for. The day itself is the title, so there is none to fill in. */
function Fill({
  fields,
  busy,
  onFilled,
}: {
  fields: Extract<Question, { kind: 'fill' }>['fields'];
  busy: boolean;
  onFilled: (values: Record<string, string>) => void;
}) {
  const { t } = useT('shell');
  const id = useId();
  const [typed, setTyped] = useState<Record<string, string>>({});
  const values = Object.fromEntries(fields.map((f) => [f.key, typed[f.key] ?? f.initial]));
  return (
    <form className="grid gap-4" onSubmit={submitData(async () => onFilled(values))}>
      {fields.map((field, index) => (
        <div key={field.key} className="grid gap-1.5">
          <Label htmlFor={`${id}-${index}`}>{plainText(field.label)}</Label>
          <Input
            id={`${id}-${index}`}
            autoFocus={index === 0}
            value={values[field.key] ?? ''}
            onChange={(event) => {
              const { value } = event.target;
              setTyped((now) => ({ ...now, [field.key]: value }));
            }}
          />
        </div>
      ))}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {t('daily.fill.create')}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** One of a day's notes, told from the others by its first words, when it was saved, and where it is. */
function NoteChoice({
  ctx,
  spaceId,
  page,
  onOpen,
}: {
  ctx: ClientContext;
  spaceId: SpaceId;
  page: DailyPage;
  onOpen: () => void;
}) {
  const { t } = useT('shell');
  const { data: entries } = useQuery(queueQuery(ctx));
  const change = pageChange(entries, page.id);
  const head = page.draftHead ?? page.publishedHead;
  const version = useQuery({
    ...useRevisionQuery(
      ctx,
      { spaceId, pageId: page.id },
      page.draftHead ? 'draft' : 'published',
      // Not asked for without one.
      head ?? ('' as never),
    ),
    enabled: head !== null && entries !== undefined && !change,
  });
  const opened = version.data?.opened;
  const payload = change?.payload ?? (opened?.kind === 'current' ? opened.payload : null);
  const saved = change ? new Date(change.at).toISOString() : version.data?.createdAt;
  const words = payload && firstWords(payload.markdown);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid w-full gap-1 rounded-control border border-input px-3 py-2.5 text-left text-sm hover:tint active:tint-strong"
    >
      <span className={words ? 'line-clamp-2' : 'text-muted-foreground'}>
        {words ? plainText(words) : payload ? t('daily.choose.empty') : t('daily.choose.unread')}
      </span>
      <span className="text-xs text-muted-foreground">
        {[
          change ? t('sidebar.onDevice') : null,
          page.publishedHead ? t('daily.choose.published') : t('daily.choose.draft'),
          saved ? t('daily.choose.saved', { when: ago(saved, new Date()) }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </button>
  );
}
