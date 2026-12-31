import { describe, expect, it } from 'vite-plus/test';
import { pageScripts } from '../src/page-scripts.ts';

/** A page in the view `target`, saying something. */
const from = (target?: number) => ({ nativeEvent: { data: 'ready', ...(target && { target }) } });

function page(module = true) {
  const ran: string[] = [];
  const scripts = pageScripts(
    module ? (view, script) => void ran.push(`${view}: ${script}`) : null,
    (script) => void ran.push(`injected: ${script}`),
  );
  return { ran, scripts };
}

describe('what the app says to a web view’s page', () => {
  // A view's own commands wait on Android until the app is back (#1855).
  it('goes by the app’s own module once the page said something, never as a view’s command', () => {
    const { ran, scripts } = page();
    // Not listening yet: a command kept for later would come after the next.
    scripts.run('hold');
    scripts.heard(from(7));
    scripts.run('let go');
    expect(ran).toEqual(['7: let go']);
  });

  it('goes to the view the page is in now', () => {
    const { ran, scripts } = page();
    scripts.heard(from(7));
    scripts.gone();
    scripts.run('to nobody');
    scripts.heard(from(9));
    // A page let go of, and one that names no view.
    scripts.heard(from(-1));
    scripts.heard(from());
    scripts.run('read');
    expect(ran).toEqual(['9: read']);
  });

  it('goes as the view’s own command where there is no module, as on iOS', () => {
    const { ran, scripts } = page(false);
    scripts.run('hold');
    scripts.heard(from(7));
    scripts.run('read');
    expect(ran).toEqual(['injected: hold', 'injected: read']);
  });
});
