// Dismiss only the visible in-app message banner by a deliberate upward swipe.
// Independent from the shopping/pickup/page gestures and push notifications.
export function shouldDismissNoticeSwipe({ deltaX, deltaY, durationMs }) {
  const up = -deltaY;
  if (![deltaX, deltaY, durationMs].every(Number.isFinite)) return false;
  if (up < 34 || Math.abs(deltaX) > up * 0.8) return false;
  // A slow, committed drag or a distinct, short upward flick both work.
  return up >= 80 || (durationMs <= 500 && up / Math.max(1, durationMs) >= 0.35);
}

export function attachNoticeSwipe(element, onDismiss, {
  now = () => performance.now(),
  schedule = (callback, ms) => setTimeout(callback, ms),
  cancel = handle => clearTimeout(handle),
} = {}) {
  let gesture = null;
  let pendingDismiss = null;
  let dismissing = false;

  function reset() {
    if (pendingDismiss !== null) cancel(pendingDismiss);
    pendingDismiss = null;
    gesture = null;
    dismissing = false;
    element.classList.remove('notice--dragging', 'notice--dismissing');
    element.style.transform = '';
    element.style.opacity = '';
  }

  function onPointerDown(event) {
    if (element.hidden || dismissing || gesture || event.isPrimary === false ||
        (event.pointerType === 'mouse' && event.button !== 0)) return;
    gesture = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: now(),
      message: element.textContent,
    };
    element.classList.add('notice--dragging');
    try { element.setPointerCapture?.(event.pointerId); }
    catch { /* iOS may have already cancelled the pointer. */ }
  }

  function onPointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const dx = event.clientX - gesture.startX;
    const up = gesture.startY - event.clientY;
    if (up < 8 || up <= Math.abs(dx) * 1.2) {
      element.style.transform = '';
      element.style.opacity = '';
      return;
    }
    const offset = Math.min(up, 160);
    element.style.transform = `translate3d(0, -${offset}px, 0)`;
    element.style.opacity = String(Math.max(0.35, 1 - offset / 220));
  }

  function onPointerUp(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const { startX, startY, startTime, message } = gesture;
    gesture = null;
    if (element.hidden || element.textContent !== message ||
        !shouldDismissNoticeSwipe({
          deltaX: event.clientX - startX,
          deltaY: event.clientY - startY,
          durationMs: Math.max(1, now() - startTime),
        })) {
      reset();
      return;
    }

    dismissing = true;
    element.classList.remove('notice--dragging');
    element.classList.add('notice--dismissing');
    // Move the entire banner above the screen, independent of its text height.
    const distance = Math.ceil(Math.max(180, element.getBoundingClientRect().bottom + 180));
    element.style.transform = `translate3d(0, -${distance}px, 0)`;
    element.style.opacity = '0';
    pendingDismiss = schedule(() => {
      pendingDismiss = null;
      // A newer error/status message must never be dismissed by an older swipe.
      if (!element.hidden && element.textContent === message) onDismiss();
      reset();
    }, 230);
  }

  function onPointerCancel(event) {
    if (gesture && gesture.pointerId === event.pointerId) reset();
  }

  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', onPointerUp);
  element.addEventListener('pointercancel', onPointerCancel);
  return {
    reset,
    destroy() {
      reset();
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('pointermove', onPointerMove);
      element.removeEventListener('pointerup', onPointerUp);
      element.removeEventListener('pointercancel', onPointerCancel);
    },
  };
}
