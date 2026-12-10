/* Add-on to an existing shopping-list PWA. No server secrets in this file. */

function base64UrlToUint8Array(value) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

export function pushSupportStatus() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { available: false, reason: 'Это устройство или браузер не поддерживает Web Push.' };
  }
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (ios && !standalone) {
    return { available: false, reason: 'На iPhone сначала добавь приложение на экран «Домой» и открой по иконке.' };
  }
  return { available: true, reason: '' };
}

async function activeSession(supabase) {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session) throw new Error('Войди в приложение под своей учётной записью.');
  return session;
}

/**
 * Call synchronously from a user click (button handler), not from app startup.
 * Options: { supabase, vapidPublicKey, workerUrl: './sw.js' }
 */
export async function enableShoppingPush({ supabase }) {
  const support = pushSupportStatus();
  if (!support.available) throw new Error(support.reason);
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Разреши уведомления в настройках устройства.');
  await activeSession(supabase);
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.active) throw new Error('Закрой приложение и снова открой его с экрана «Домой».');
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const { data, error } = await supabase.functions.invoke('shopping-push-register', { body: { action: 'config' } });
    if (error || !data?.publicKey) throw new Error('Сервер уведомлений пока недоступен.');
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: base64UrlToUint8Array(data.publicKey),
    });
  }
  const { error } = await supabase.functions.invoke('shopping-push-register', {
    body: { action: 'subscribe', subscription: subscription.toJSON() },
  });
  if (error) throw new Error('Не удалось включить уведомления. Попробуй ещё раз.');
  return true;
}

export async function disableShoppingPush({ supabase, workerUrl = './sw.js' }) {
  await activeSession(supabase);
  const registration = await navigator.serviceWorker.getRegistration(workerUrl);
  const subscription = registration ? await registration.pushManager.getSubscription() : null;
  if (!subscription) return true;
  const { error } = await supabase.functions.invoke('shopping-push-register', {
    body: { action: 'unsubscribe', endpoint: subscription.endpoint },
  });
  if (error) throw new Error(`Не удалось отключить уведомления: ${error.message}`);
  await subscription.unsubscribe();
  return true;
}

export async function shoppingPushIsEnabled({ workerUrl = './sw.js' } = {}) {
  if (!pushSupportStatus().available || Notification.permission !== 'granted') return false;
  const registration = await navigator.serviceWorker.getRegistration(workerUrl);
  return Boolean(registration && await registration.pushManager.getSubscription());
}
