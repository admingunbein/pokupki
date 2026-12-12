import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROW_EXIT_TIMING, exitPosition, shouldAnimateRowExit, createListExitAnimator }
  from '../src/list-exit-animation.js';

const mkRow = (kind = 'item', height=76) => ({
  classList: { contains:klass => klass === kind },
  getBoundingClientRect: () => ({ height }),
  parentElement:null,
});
function group(count,kind='item') {
  const container={children:[]};
  for (let i=0;i<count;i++) {
    const row=mkRow(kind);
    row.parentElement=container;
    container.children.push(row);
  }
  return container;
}

test('approved 84% shrink; all lists share slightly slower motion than v8.16', () => {
  assert.equal(ROW_EXIT_TIMING.scale,.84);
  assert.ok(ROW_EXIT_TIMING.moveMs < ROW_EXIT_TIMING.closeMs);
  assert.equal(ROW_EXIT_TIMING.moveMs, 335);
  assert.equal(ROW_EXIT_TIMING.closeMs, 480);
  assert.equal(ROW_EXIT_TIMING.lastFadeMs, 335);
  assert.equal(ROW_EXIT_TIMING.lastCloseMs, 390);
  assert.equal(ROW_EXIT_TIMING.lastCloseDelayMs, 130);
  assert.ok(ROW_EXIT_TIMING.timeoutMs > ROW_EXIT_TIMING.closeMs);
  assert.ok(ROW_EXIT_TIMING.lastFadeMs < ROW_EXIT_TIMING.closeMs);
});
test('top row receives first rounding target; last row receives bottom rounding target', () => {
  const list=group(3);
  assert.deepEqual({ ...exitPosition(list.children[0],list),next:null,previous:null },
    {index:0,count:3,isFirst:true,isLast:false,next:null,previous:null});
  assert.equal(exitPosition(list.children[1],list).isLast,false);
  const last=exitPosition(list.children[2],list);
  assert.equal(last.isLast,true);
  assert.equal(last.previous,list.children[1]);
  assert.equal(last.next,null);
});
test('owner blocks have INDEPENDENT last rows even with a block below', () => {
  const vova=group(2,'item');
  const olya=group(4,'item');
  const vovaLast=exitPosition(vova.children[1],vova);
  const olyaLast=exitPosition(olya.children[3],olya);
  assert.ok(vovaLast.isLast && olyaLast.isLast);
  assert.equal(vovaLast.count,2);
  assert.equal(olyaLast.count,4);
});
test('completed shopping wrappers and PVZ wrappers are treated as independent rows', () => {
  const bought=group(2,'done-item-row');
  const pickup=group(1,'pickup-row');
  assert.ok(exitPosition(bought.children[1],bought).isLast);
  assert.ok(exitPosition(pickup.children[0],pickup).isLast);
});
test('guard rejects selections, reduced motion, hidden page and zero-height content', () => {
  const list=group(1);
  const row=list.children[0];
  assert.ok(shouldAnimateRowExit({row,container:list}));
  assert.equal(shouldAnimateRowExit({row,container:list,reducedMotion:true}),false);
  assert.equal(shouldAnimateRowExit({row,container:list,batch:true}),false);
  assert.equal(shouldAnimateRowExit({row,container:list,visible:false}),false);
  assert.equal(shouldAnimateRowExit({row:mkRow('item',0),container:list}),false);
});
test('fallback commits immediately when animation is disabled', () => {
  let committed=0;
  const animator=createListExitAnimator({prefersReducedMotion:()=>true});
  const list=group(1);
  assert.equal(animator.play({row:list.children[0],checked:true,commit:()=>committed++}),false);
  assert.equal(committed,1);
  assert.equal(animator.active,false);
});
test('app handles shopper/task/PVZ through same animation but never delays outbox enqueue', async () => {
  const fs = await import('node:fs/promises');
  const source = await fs.readFile(new URL('../src/app.js',import.meta.url),'utf8');
  const css = await fs.readFile(new URL('../src/style.css',import.meta.url),'utf8');
  const setDone=source.slice(source.indexOf('function setDone('),source.indexOf('function setTaskDone('));
  assert.match(setDone,/checkboxQueue\.enqueue\(args, items\)/);
  assert.match(source,/rowExitAnimator\.play\(\{ row, checked:entry\.args\.p_done/);
  assert.match(source,/commit:\(\) => paintCheckboxImmediately\(id\)/);
  assert.match(source,/commit:\(\) => paintTaskImmediately\(id\)/);
  assert.match(css,/\.status-exit-shell\.status-exit-last\.status-exit-running>\.status-exit-visual\{\s*transform:scale\(\.84\);opacity:0/);
  assert.match(css,/\.items>\.status-exit-shell~\.item/);
  assert.match(css,/\.status-round-bottom\.status-round-active/);
});

test('last visible task can morph directly to empty owner block', async () => {
  const fs = await import('node:fs/promises');
  const app = await fs.readFile(new URL('../src/app.js',import.meta.url), 'utf8');
  const motion = await fs.readFile(new URL('../src/list-exit-animation.js',import.meta.url), 'utf8');
  const css = await fs.readFile(new URL('../src/style.css',import.meta.url), 'utf8');
  assert.match(app, /listId === 'vova-tasks' \|\| listId === 'olya-tasks'/);
  assert.match(app, /emptyMarkup, commit:\(\) => paintTaskImmediately\(id\)/);
  assert.match(motion, /position\.count === 1 && emptyMarkup/);
  assert.match(motion, /--exit-empty-height/);
  assert.match(css, /\.status-exit-shell\.status-exit-has-empty\.status-exit-running\s*\{/);
  assert.match(css, /height:var\(--exit-empty-height\)/);
});

// Guard against a timer-only change: the CSS must actually reflect the timing.
test('CSS exit timings match the shared animator on all pages', async () => {
  const fs = await import('node:fs/promises');
  const css = await fs.readFile(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /transition:transform 335ms cubic-bezier/);
  assert.match(css, /transition:height 480ms cubic-bezier/);
  assert.match(css, /transition-duration:335ms/);
  assert.match(css, /transition:height 390ms cubic-bezier\(\.23,\.83,\.30,1\) 130ms/);
  assert.match(css, /transition:border-top-left-radius 480ms/);
  assert.match(css, /transition:border-bottom-left-radius 480ms/);
  assert.match(css, /\.status-exit-shell\.status-exit-has-empty\.status-exit-running\{[^}]*height:var\(--exit-empty-height\);[^}]*480ms/s);
});
