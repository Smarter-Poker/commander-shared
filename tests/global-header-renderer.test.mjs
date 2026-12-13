import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/components/commander/shared/CommanderLayout.jsx', import.meta.url), 'utf8');

// This package intentionally runs dependency-free node:test checks. Evaluate
// the actual header-selection expression, replacing only the JSX default with
// a sentinel. The consumer's browser checks cover the resulting React tree.
const selection = source.match(/\{(typeof renderGlobalHeader === 'function' \? renderGlobalHeader\(\{[\s\S]*?\}\)) : \(\s*(<header className="cmd-approved-header"[\s\S]*?<\/header>)\s*\)\}/);
assert.ok(selection, 'the optional renderer and existing header share one exclusive branch');
const selectHeader = new Function('renderGlobalHeader', 'profileAvatar', 'setMenuOpen', 'defaultHeader', `return (${selection[1]} : defaultHeader);`);

test('existing callers keep the default header without supplying a renderer', () => {
  assert.match(source, /export default function CommanderLayout\(\{\s*children,\s*title,\s*renderGlobalHeader\b/);
  const defaultHeader = { type: 'existing-header' };
  for (const absent of [undefined, null, false]) {
    assert.equal(selectHeader(absent, '/avatar.png', () => assert.fail('menu opened during render'), defaultHeader), defaultHeader);
  }
  assert.match(selection[2], /src=\{profileAvatar\}/);
  assert.match(selection[2], /onClick=\{\(\) => setMenuOpen\(true\)\}/);
});

test('a consumer header receives the current portrait and opens the existing menu on request', () => {
  const renderedHeader = { type: 'consumer-header' };
  const menuTransitions = [];
  let headerProps;
  let renders = 0;
  const renderer = (props) => {
    renders += 1;
    headerProps = props;
    return renderedHeader;
  };

  assert.equal(selectHeader(renderer, '/current-profile.webp', (open) => menuTransitions.push(open), {}), renderedHeader);
  assert.equal(renders, 1);
  assert.equal(headerProps.profileAvatar, '/current-profile.webp');
  assert.deepEqual(Object.keys(headerProps).sort(), ['onOpenMenu', 'profileAvatar']);
  assert.deepEqual(menuTransitions, []);
  headerProps.onOpenMenu();
  assert.deepEqual(menuTransitions, [true]);
});

test('an intentional empty consumer header does not bring back the default artwork', () => {
  assert.equal(selectHeader(() => null, null, () => {}, { type: 'existing-header' }), null);
});
