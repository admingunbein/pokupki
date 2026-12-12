import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldDismissNoticeSwipe, attachNoticeSwipe } from '../src/notice-swipe.js';

const source = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

function fakeNotice() {
  const handlers = new Map();
  const classes = new Set();
  return {
    hidden: false,
    textContent: 'Эта покупка уже находится в «Что забрать».',
    style: { transform: '', opacity: '' },
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
    },
    getBoundingClientRect: () => ({ top: 100, bottom: 220, height: 120 }),
    setPointerCapture() {},
    addEventListener(name, fn) { handlers.set(name, fn); },
    removeEventListener(name) { handlers.delete(name); },
    emit(name, event) { handlers.get(name)?.(event); },
  };
}
function pointer(id, x, y) {
  return { pointerId: id, clientX: x, clientY: y, isPrimary: true, pointerType: 'touch' };
}

for (const [label, args, expected] of [
  ['fast short upward flick', {deltaX:3, deltaY:-44, durationMs:100}, true],
  ['slow long upward drag', {deltaX:4, deltaY:-85, durationMs:820}, true],
  ['ordinary short movement', {deltaX:2, deltaY:-22, durationMs:60}, false],
  ['slow short scroll', {deltaX:2, deltaY:-49, durationMs:800}, false],
  ['horizontal page swipe', {deltaX:-100, deltaY:-45, durationMs:150}, false],
  ['downward pull refresh', {deltaX:0, deltaY:105, durationMs:120}, false],
  ['diagonal swipe', {deltaX:48, deltaY:-53, durationMs:110}, false],
]) {
  test(`notice gesture: ${label}`, () => {
    assert.equal(shouldDismissNoticeSwipe(args), expected);
  });
}

test('upward flick animates and removes only the original alert', () => {
  const node = fakeNotice();
  let time = 0;
  let scheduled;
  let count = 0;
  const gesture = attachNoticeSwipe(node, () => { count++; node.hidden = true; }, {
    now: () => time,
    schedule: fn => { scheduled = fn; return 123; },
    cancel: () => { scheduled = null; },
  });
  node.emit('pointerdown', pointer(1, 200, 190));
  time = 100;
  node.emit('pointermove', pointer(1, 196, 146));
  assert.match(node.style.transform, /translate3d\(0, -44px/);
  node.emit('pointerup', pointer(1, 196, 146));
  assert.equal(node.classList.contains('notice--dismissing'), true);
  assert.equal(count, 0); // Keep the content until fly-away completes.
  scheduled();
  assert.equal(count, 1);
  assert.equal(node.hidden, true);
  gesture.destroy();
});

test('sideways swipe does not dismiss a notice', () => {
  const node = fakeNotice();
  let count = 0;
  const gesture = attachNoticeSwipe(node, () => count++);
  node.emit('pointerdown', pointer(3, 250, 180));
  node.emit('pointermove', pointer(3, 160, 165));
  node.emit('pointerup', pointer(3, 160, 165));
  assert.equal(count, 0);
  assert.equal(node.style.transform, '');
  gesture.destroy();
});

test('replacing a message cancels a prior flying dismissal', () => {
  const node = fakeNotice();
  let time = 0;
  let scheduled;
  let count = 0;
  const gesture = attachNoticeSwipe(node, () => count++, {
    now: () => time,
    schedule: fn => { scheduled = fn; return 9; },
    cancel: () => { scheduled = null; },
  });
  node.emit('pointerdown', pointer(1, 200, 180));
  time = 95;
  node.emit('pointerup', pointer(1, 200, 128));
  assert.equal(typeof scheduled, 'function');
  node.textContent = 'Новое предупреждение об ошибке';
  const oldCompletion = scheduled;
  gesture.reset();
  oldCompletion(); // Even if a queued callback fires, the newer alert stays.
  assert.equal(count, 0);
  assert.equal(node.hidden, false);
  assert.equal(node.textContent, 'Новое предупреждение об ошибке');
  gesture.destroy();
});

test('notice swipe is attached only to alert; other app gestures remain intact', () => {
  assert.match(html, /id="notice" class="notice" role="alert"/);
  assert.match(source, /attachNoticeSwipe\(noticeElement, \(\) => notice\(\)\)/);
  assert.match(css, /#notice\.notice\s*\{[^}]*touch-action:none;/);
  assert.doesNotMatch(css, /(?:^|\n)(?:body|\.app|\.pages-viewport)\s*\{[^}]*touch-action:none;/);
  assert.match(source, /pageAfterSwipe\(activePage/);
  assert.match(source, /pickupThrowEligible/);
});
