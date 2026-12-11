export function parseItems(text) {
  const items = text.split(/[,;\n]+/u).map(s => s.trim().replace(/\s+/gu, ' ')).filter(Boolean);
  if (!items.length) throw new Error('Напишите хотя бы один товар.');
  if (items.length > 50) throw new Error('За один раз можно добавить до 50 товаров.');
  if (items.some(s => s.length > 120)) throw new Error('Название товара должно быть не длиннее 120 символов.');
  return items;
}
export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
export function makeStatusPayload(rows, done, requestId) {
  return { p_request_id: requestId, p_changes: rows.map(row => ({ id: row.id, version: row.version })), p_done: done };
}

export function parseCategoryName(text) {
  const name = String(text).trim().replace(/\s+/gu, ' ');
  if (!name || name.length > 36) throw new Error('Название категории: от 1 до 36 символов.');
  if (['общие','все'].includes(name.toLocaleLowerCase('ru'))) throw new Error('Это название зарезервировано для системной категории.');
  return name;
}
