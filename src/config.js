export function configError(url, key) {
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(url)) return 'Укажите URL проекта Supabase в настройках сборки.';
  if (key.startsWith('sb_publishable_') && key.length > 30 && !key.includes('REPLACE')) return '';
  try {
    const payload = JSON.parse(atob(key.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    if (payload.role === 'anon') return '';
  } catch { /* Not a legacy JWT. */ }
  return 'Нужен публичный publishable или legacy anon key. Секретные ключи запрещены.';
}
