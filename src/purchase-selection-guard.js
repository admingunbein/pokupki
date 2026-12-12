// Cancel browser-native text selection, dragging, and copy/callout menus on
// shopping purchase buttons. The same guard deliberately excludes text fields,
// task rows, categories, PVZ controls and the rest of the application.
const PURCHASE_SELECTOR = '#shopping .buy-page .buy-item';

export function shouldSuppressPurchaseSelection(target) {
  return Boolean(target && typeof target.closest === 'function' && target.closest(PURCHASE_SELECTOR));
}

export function suppressNativePurchaseSelection(event) {
  if (!shouldSuppressPurchaseSelection(event?.target)) return false;
  if (event.cancelable !== false) event.preventDefault();
  return true;
}
