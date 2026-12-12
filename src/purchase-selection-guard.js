// Cancel browser-native text selection, dragging, and copy/callout menus on
// shopping rows and the PVZ box/floating card. The guard excludes text fields,
// task rows, categories and the rest of the application.
const PURCHASE_SELECTOR = '#shopping .buy-page .buy-item, #shopping .buy-page .done-item-row, #pickup-floating, #pickup-drop';

export function shouldSuppressPurchaseSelection(target) {
  return Boolean(target && typeof target.closest === 'function' && target.closest(PURCHASE_SELECTOR));
}

export function suppressNativePurchaseSelection(event) {
  if (!shouldSuppressPurchaseSelection(event?.target)) return false;
  if (event.cancelable !== false) event.preventDefault();
  return true;
}
