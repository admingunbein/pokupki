// The offline/server-unavailable indicator lives in the footer, not at the top
// of the shopping screen. It is hidden when connectivity is healthy.
export function connectivityInfo({signedIn, online, serverUnavailable, hasSnapshot, pendingCount = 0}) {
  if (!signedIn || (online && !serverUnavailable)) return null;
  const heading = online ? 'Нет связи с сервером' : 'Нет подключения';
  if (!hasSnapshot) return {
    heading,
    description: `${heading}. Сохранённого списка пока нет. Для первой загрузки нужен интернет и доступ к серверу.`,
  };
  const unsynced = Math.max(0, Number(pendingCount) || 0);
  return {
    heading,
    description: `${heading}. Показываем сохранённый список. Изменения отправятся после восстановления связи.${unsynced ? ` Ожидают отправки: ${unsynced}.` : ''}`,
  };
}
