// What a plugin's frame (`frame.ts`) and the page that made it
// (`frames.ts`) say to each other, as window messages. Types only: the
// frame's runtime is built on its own, and only these cross between them.
import type { AppLocation, PageRef, PluginErrorCode, PropertyValue } from '@wikistow/plugin-sdk';
import type { Manifest } from '@wikistow/plugin-sdk/manifest';
import type { AnswerMessage, CallMessage } from './frame-calls';

/** A page handle a view or command is given (`PageHandle`), by the page's number for it. */
export type HandleData = {
  id: number;
  page: PageRef;
  /** It has `edit`: the plugin may change the page shown. */
  edit: boolean;
  /** It has `editor`: the page is open in the editor. */
  editor: boolean;
};

type Properties = Readonly<Record<string, PropertyValue>> | null;

/** What a view frame draws, with the props it is drawn for, as data: each setter is whether there is one. */
export type Drawing =
  | {
      kind: 'block';
      type: string;
      props: {
        source: string;
        page: PageRef;
        properties: Properties;
        setSource: boolean;
        setProperty: boolean;
      };
    }
  | {
      kind: 'inline';
      type: string;
      props: {
        text: string;
        page: PageRef;
        properties: Properties;
        setText: boolean;
        setProperty: boolean;
      };
    }
  | {
      kind: 'region';
      region: string;
      id: string;
      props: { page: HandleData };
      /** Sized to what it draws both ways, as a toolbar's button in a row. */
      inline: boolean;
    }
  /** A plugin's own page (`app.view`): its view gets `openPage`, which asks the page. */
  | { kind: 'appView'; id: string }
  /**
   * A region the plugin replaces (`search.results`), given what the app
   * gives it, as plain data, numbered (`gen`): given new inputs (`props`),
   * the frame draws them in place.
   */
  | { kind: 'replace'; region: string; props: unknown; gen: number };

/** What a frame starts with. */
export type FrameStart = {
  role: 'home' | 'view';
  manifest: Pick<Manifest, 'id' | 'name' | 'blocks' | 'inline' | 'replaces'>;
  /** Its `ui` file's text. */
  code: string;
  /** Its stylesheets' text, and the page's look the frame takes. */
  styles: string[];
  language: string;
  location: AppLocation;
  /** What a view frame draws; none for a home. */
  draw: Drawing | null;
};

export type ToFrame =
  | { type: 'start'; start: FrameStart }
  /** The answer to call `id` of the frame's load `load` (`frame-calls.ts`). */
  | AnswerMessage
  | { type: 'event'; event: string; payload: unknown }
  | { type: 'command'; id: number; commandId: string; page: HandleData }
  /** Where the person is now, kept for `host.app.location.get`, told to no handler. */
  | { type: 'location'; location: AppLocation }
  /** The page's look where the view is now (`lookOf`), as its palette or theme changed: in place of the one it started with. */
  | { type: 'look'; look: string }
  /** A replacing view's new inputs, numbered: drawn in place of what it drew (`replace` only). */
  | { type: 'props'; props: unknown; gen: number };

export type Registered = {
  blocks: string[];
  inline: string[];
  regions: { region: string; id: string; title?: string }[];
  replaced: { region: string; id: string }[];
  commands: { id: string; title: string }[];
  /** The events its handlers listen for. */
  events: string[];
};

export type ToPage =
  /** The frame's runtime has loaded: it waits for `start`. */
  | { type: 'ready' }
  /** A host call, numbered within the frame's load, which it names (`frame-calls.ts`). */
  | CallMessage
  | ({ type: 'registered' } & Registered)
  | { type: 'started' }
  | { type: 'startFailed'; message: string }
  /** `gen`: a replacing view's, for the inputs it failed to draw. */
  | { type: 'failed'; message: string; gen?: number }
  | { type: 'size'; width: number; height: number }
  | { type: 'commandDone'; id: number; error?: { code: PluginErrorCode; message: string } }
  | { type: 'handlerFailed'; event: string; message: string }
  /** The events a view frame's handlers listen for now (a home says them in `registered`). */
  | { type: 'listening'; events: string[] }
  /**
   * A replacing view drew something for the inputs numbered `gen`, as the
   * web judges it once it is drawn (`replace` only); one that drew nothing
   * says `failed`.
   */
  | { type: 'drawn'; gen: number };
