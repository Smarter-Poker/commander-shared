import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const layout = read('../src/components/commander/shared/CommanderLayout.jsx');
const dialog = read('../src/components/commander/shared/UpgradePlanDialog.jsx');
const styles = read('../src/components/commander/shared/UpgradePlanDialog.module.css');

test('the locked menu action reaches one named native modal and preserves subscription navigation', () => {
  assert.doesNotMatch(layout, /import UpgradePlanDialog from '\.\/UpgradePlanDialog'/);
  assert.match(layout, /lazy\(\(\) => import\('\.\/UpgradePlanDialog'\)\)/);
  const block = layout.split('{/* ── UPGRADE MODAL ── */}')[1].split('{/* ── CLUB PAGE CREATION POPUP')[0];
  assert.match(block, /showUpgradeModal && \([\s\S]*<UpgradePlanDialog/);
  assert.match(block, /upgrade=\{showUpgradeModal\}/);
  assert.match(block, /onClose=\{\(\) => setShowUpgradeModal\(null\)\}/);
  assert.match(block, /setShowUpgradeModal\(null\);[\s\S]*setMenuOpen\(false\);[\s\S]*router.push\('\/commander\/settings\?tab=subscription'\)/);
  assert.doesNotMatch(block, /linear-gradient|<div|style=/);
  assert.match(dialog, /<dialog[\s\S]*role="dialog"[\s\S]*aria-modal="true"/);
  for (const [relation, id] of [['labelledby', 'commander-upgrade-title'], ['describedby', 'commander-upgrade-description']]) {
    assert.ok(dialog.includes(`aria-${relation}="${id}"`));
    assert.ok(dialog.includes(`id="${id}"`));
  }
});

test('the modal owns focus, Escape, backdrop dismissal and restores the working screen', () => {
  assert.match(dialog, /dialog\.showModal\(\)/);
  assert.match(dialog, /if \(dialog\.open\) dialog\.close\(\)/);
  assert.match(dialog, /document\.body\.style\.overflow = previousOverflow/);
  assert.match(dialog, /opener\.isConnected\) opener\.focus\(\{ preventScroll: true \}\)/);
  assert.match(dialog, /onCancel=\{\(event\) => \{ event\.preventDefault\(\); onClose\(\); \}\}/);
  assert.match(dialog, /event\.target === dialogRef\.current\) onClose\(\)/);
  assert.match(dialog, /onKeyDown=\{containTab\}/);
  assert.match(dialog, /event\.shiftKey && document\.activeElement === first/);
  assert.match(dialog, /!event\.shiftKey && document\.activeElement === last/);
  assert.match(dialog, /<button ref=\{dismissButtonRef\}[^>]*onClick=\{onClose\}>\s*Maybe Later/);
  assert.match(layout, /setShowUpgradeModal\(\{\s*opener: document\.activeElement/);
  assert.match(dialog, /const opener = upgrade\.opener\?\.isConnected \? upgrade\.opener : document\.activeElement;[\s\S]*dialog\.showModal\(\);\s*dismissButtonRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(dialog, /autoFocus/);
});

test('deferred options have a cancellable loading status and can retry a failed chunk after remount', () => {
  const wrapper = layout.split('function UpgradePlanDialog(props) {')[1].split('const NAV_ITEMS')[0];
  assert.match(wrapper, /useState\(\(\) => lazy\(\(\) => import\('\.\/UpgradePlanDialog'\)\)\)/);
  assert.match(wrapper, /<Suspense fallback=/);
  assert.match(wrapper, /role="status"/);
  assert.match(wrapper, /onClick=\{cancelLoading\}>Cancel/);
  assert.match(wrapper, /props\.onClose\(\);[\s\S]*opener\?\.isConnected\) opener\.focus/);
  assert.match(layout, /<CommanderErrorBoundary>[\s\S]*<UpgradePlanDialog[\s\S]*<\/CommanderErrorBoundary>/);
});

test('the dialog and both controls share workspace material and fit a short phone viewport', () => {
  assert.match(dialog, /sd-panel cmd-upgrade-modal/);
  assert.match(dialog, /sd-button sd-primary/);
  assert.equal((dialog.match(/sd-button/g) || []).length, 2);
  for (const token of ['--sd-navy', '--sd-panel-depth', '--sd-control', '--sd-key-depth', '--sd-cobalt']) {
    assert.ok(styles.includes(`var(${token},`), token + ' has a fallback for each consumer');
  }
  assert.match(styles, /max-height: calc\(100dvh - 32px\)/);
  assert.match(styles, /overflow-y: auto/);
  assert.match(styles, /min-height: 44px/);
  assert.doesNotMatch(styles, /#1a1a2e|#EF4444|#22D3EE/i);
});
