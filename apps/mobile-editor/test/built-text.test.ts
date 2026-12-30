import { describe, expect, it } from 'vite-plus/test';
import { scriptsOf, withoutNul, withoutPreloads } from '../src/built-text';

const run = (code: string): unknown => new Function('a', `return ${code}`)('x');

describe('withoutNul', () => {
  it.each([
    ['a template literal', '`${a}\0${a}`', 'x\0x'],
    ['a template literal, before a digit', '`\x001${a}`', '\x001x'],
    ['a string', '"a\0b"', 'a\0b'],
    ['a regular expression', '"a\0b".replace(/[\0]/, "-")', 'a-b'],
  ])('leaves no NUL in %s, which still means the same', (_where, code, value) => {
    expect(code).toContain('\0');
    const built = withoutNul(code);
    expect(built).not.toContain('\0');
    expect(run(built)).toBe(value);
  });
});

describe('withoutPreloads', () => {
  it.each([
    ['as Vite wrote it before 8.4', '__VITE_PRELOAD__'],
    ['with the hash it has since', '__VITE_PRELOAD__d6f5231f9b64f8bcf30783b0c19058dd'],
  ])('takes out a placeholder %s', (_which, marker) => {
    expect(withoutPreloads(`load(()=>a,${marker},b);load(()=>c,${marker})`)).toBe(
      'load(()=>a,void 0,b);load(()=>c,void 0)',
    );
  });
});

it('finds a page’s scripts, and which are modules', () => {
  const page = '<head><script>a</script><style>s</style><script type="module">b\n</script></head>';
  expect(scriptsOf(page)).toEqual([
    { code: 'a', module: false },
    { code: 'b\n', module: true },
  ]);
});
