// A purely presentational removal transition. The caller must persist the
// optimistic status change BEFORE calling play(). The old DOM row remains for
// the duration, while its parent slot collapses and following rows cover it.
// This module never sends requests and never writes to the offline outbox.
export const ROW_EXIT_TIMING = Object.freeze({
  moveMs: 335,
  closeMs: 480,
  lastFadeMs: 335,
  lastCloseMs: 390,
  lastCloseDelayMs: 130,
  timeoutMs: 650,
  scale: 0.84,
});

// A 'last' row is the last in its OWN list container. In particular, Vova's
// last task is not made 'middle' by Olya's group further down the page.
export function exitPosition(row, container) {
  if (!row || !container || row.parentElement !== container) return null;
  const rows = [...container.children].filter(element =>
    element.classList?.contains('item') ||
    element.classList?.contains('done-item-row') ||
    element.classList?.contains('pickup-row'));
  const index = rows.indexOf(row);
  if (index < 0) return null;
  return { index, count:rows.length, isFirst:index === 0, isLast:index === rows.length - 1,
    previous:rows[index - 1] || null, next:rows[index + 1] || null };
}

export function shouldAnimateRowExit({ row, container, reducedMotion = false, batch = false, visible = true } = {}) {
  return !reducedMotion && !batch && visible && !!exitPosition(row,container) &&
    row.getBoundingClientRect().height > 0;
}

export function createListExitAnimator({ onLayoutChange = () => {},
  prefersReducedMotion = () => typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches } = {}) {
  let current = null;

  function finish() { current?.finish(); }
  // Called before a full list redraw, where the queue projection ALREADY holds
  // the latest state. Do not invoke a stale callback during that redraw.
  function cancel() { current?.cancel(); }
  function cancelWithin(...roots) {
    if (current && roots.some(root => root && (root === current.container || root.contains(current.container)))) current.cancel();
  }

  function play({ row, checked, commit, batch = false, visible = true, emptyMarkup = '' } = {}) {
    // Finishing the previous transition also paints its final projected state.
    // Keep at most one temporary wrapper per page to avoid nested ghosts.
    finish();
    const container = row?.parentElement;
    const position = exitPosition(row, container);
    if (!position || !shouldAnimateRowExit({row,container,reducedMotion:prefersReducedMotion(),batch,visible})) {
      commit?.();
      return false;
    }

    const height = row.getBoundingClientRect().height;
    const doc = row.ownerDocument;
    const shell = doc.createElement('div');
    shell.className = `status-exit-shell ${position.isLast ? 'status-exit-last' : 'status-exit-covered'}`;
    shell.style.setProperty('--exit-row-height', `${height}px`);
    const source = row.querySelector('.item') || row;
    source.classList.toggle('done', !!checked);
    source.setAttribute('aria-pressed', String(!!checked));
    const check = source.querySelector('.check');
    if (check) {
      check.textContent = checked ? '✓' : '';
      if (checked) check.classList.add('status-check-pop');
    }
    row.classList.add('status-exit-visual');
    row.setAttribute('aria-hidden', 'true');
    if ('inert' in row) row.inert = true;
    else row.style.pointerEvents = 'none';

    container.insertBefore(shell, row);
    shell.appendChild(row);
    // When the sole item in a block is checked, morph the container directly
    // to its compact empty state. Without this, an empty-state banner would
    // suddenly pop in AFTER a collapse to zero and jolt the block below.
    if (position.count === 1 && emptyMarkup) {
      const template = doc.createElement('template');
      template.innerHTML = emptyMarkup;
      const empty = template.content.firstElementChild;
      if (empty) {
        empty.classList.add('status-exit-empty');
        empty.setAttribute('aria-hidden', 'true');
        shell.appendChild(empty);
        shell.classList.add('status-exit-has-empty');
        shell.style.setProperty('--exit-empty-height', `${empty.getBoundingClientRect().height}px`);
      }
    }
    const prev = position.previous;
    const next = position.next;
    if (position.isFirst && next) next.classList.add('status-round-top');
    if (position.isLast && prev) prev.classList.add('status-round-bottom');

    let animationFrame = null;
    let timer = null;
    let ended = false;
    const cleanup = (paint) => {
      if (ended) return;
      ended = true;
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
      if (timer !== null) clearTimeout(timer);
      prev?.classList.remove('status-round-bottom', 'status-round-active');
      next?.classList.remove('status-round-top', 'status-round-active');
      row.classList.remove('status-exit-visual');
      row.removeAttribute('aria-hidden');
      if ('inert' in row) row.inert = false;
      row.style.pointerEvents = '';
      // Unwrap immediately before the final DOM update: no intermediate paint.
      if (shell.isConnected && row.parentElement === shell) shell.replaceWith(row);
      if (current === transition) current = null;
      if (paint) commit?.();
      onLayoutChange();
    };
    const transition = {
      container,
      finish: () => cleanup(true),
      cancel: () => cleanup(false),
    };
    current = transition;
    // Force the inserted shell's STARTING style to be calculated before the
    // end-state class is applied. Without this Safari/Chromium may combine
    // both writes in a single frame and skip the transition entirely.
    void shell.getBoundingClientRect().height;
    void row.getBoundingClientRect().height;
    // A single rAF ensures the browser sees the initial height and the
    // checkbox checked before beginning the outgoing transition.
    animationFrame = requestAnimationFrame(() => {
      animationFrame = null;
      if (ended) return;
      shell.classList.add('status-exit-running');
      prev?.classList.add('status-round-active');
      next?.classList.add('status-round-active');
      onLayoutChange();
    });
    // Safety fallback for Safari backgrounding, interrupted CSS transitions,
    // and users who navigate while an animation is running.
    timer = setTimeout(transition.finish, ROW_EXIT_TIMING.timeoutMs);
    return true;
  }

  return { play, finish, cancel, cancelWithin, get active() { return current !== null; } };
}
