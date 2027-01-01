import { describe, expect, it } from 'vite-plus/test';
import { AppPicker } from '../src/app-picker.ts';
import type { FromEditor } from '../src/bridge.ts';

/** The picker, and what the editor's page told the app. */
function picker() {
  const said: FromEditor[] = [];
  return { said, picker: new AppPicker((message) => void said.push(message)) };
}

describe('files chosen in the app’s picker (#1891)', () => {
  it('go to the control that asked, each named by the app’s key, and end the app’s count', () => {
    const { picker: app, said } = picker();
    const cursor: File[][] = [];
    const end: File[][] = [];
    app.onEnd((files) => void end.push(files));
    app.pick((files) => void cursor.push(files));
    expect(said).toEqual([{ type: 'choose', id: 1 }]);
    app.chosen({ type: 'chosen', id: 1, keys: [7, 8] });
    expect(end).toEqual([]);
    expect(cursor.map((files) => files.map(app.keyOf))).toEqual([[7, 8]]);
    expect(said.slice(1)).toEqual([{ type: 'adding', on: false }]);
    // One of the page's own is never taken for one of them.
    expect(app.keyOf(new File([], ''))).toBeUndefined();
  });

  it('none chosen puts nothing in, and ends no count, as the app began none', () => {
    const { picker: app, said } = picker();
    const taken: File[][] = [];
    app.pick((files) => void taken.push(files));
    app.chosen({ type: 'chosen', id: 1, keys: [] });
    expect(taken).toEqual([]);
    expect(said).toEqual([{ type: 'choose', id: 1 }]);
  });

  it('chosen before a lock wait for the editor, then go in at the end of the page', () => {
    const { picker: app, said } = picker();
    app.chosen({ type: 'chosen', id: null, keys: [3] });
    // Still counted by the app: a lock now would lose them.
    expect(said).toEqual([]);
    const end: File[][] = [];
    app.onEnd((files) => void end.push(files));
    expect(end.map((files) => files.map(app.keyOf))).toEqual([[3]]);
    expect(said).toEqual([{ type: 'adding', on: false }]);
  });
});
