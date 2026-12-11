// Category palettes are presentation-only. Persisted color_slot is allocated
// by Supabase so both devices always use the same color for a category.
export const ALL_CATEGORY = 'all';
export const GENERAL_CATEGORY = 'general';

const GENERAL = Object.freeze({ bg: '#e8f3ff', border: '#c4dcf4', ink: '#245582' });
const ALL = Object.freeze({ bg: '#eff2f7', border: '#cfd7e3', ink: '#3e536c' });
const PALETTE = Object.freeze([
  { bg: '#f0e9ff', border: '#d9c8f5', ink: '#5e438a' }, // Олины / Lavender
  { bg: '#fff0e2', border: '#f4d0b1', ink: '#80502a' }, // Поездка / Peach
  { bg: '#e6f8ef', border: '#b8e4cb', ink: '#246d4b' }, // Mint
  { bg: '#fff6db', border: '#ebdda3', ink: '#786019' }, // Butter
  { bg: '#ffebf0', border: '#efc3d0', ink: '#873e59' }, // Pink
  { bg: '#e5f6fd', border: '#bee2f1', ink: '#23677d' }, // Cyan
  { bg: '#f7eafb', border: '#e3c2ee', ink: '#7a418a' }, // Orchid
  { bg: '#e4f6f5', border: '#b4e1de', ink: '#276f6c' }, // Teal
  { bg: '#ffefeb', border: '#f1cbc1', ink: '#8b493b' }, // Coral
  { bg: '#ebedff', border: '#cdd2f3', ink: '#474f91' }, // Periwinkle
  { bg: '#f0f8e3', border: '#d2e7b5', ink: '#56702e' }, // Lime
  { bg: '#f9f0e4', border: '#e7d4b9', ink: '#786046' }, // Sand
  { bg: '#e8f3ef', border: '#c4dfd3', ink: '#326956' }, // Sage
  { bg: '#fff1f6', border: '#ebcbdc', ink: '#7f4b69' }, // Dusty rose
]);

function stableFallbackSlot(id) {
  // Before the new SQL migration: non-blocking, predictable colors even when
  // the existing Supabase rows do not yet have color_slot.
  const text = String(id ?? '');
  let hash = 2166136261;
  for (const char of text) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return (hash % PALETTE.length) + 1;
}

export function categoryTheme(categoryId, categories = []) {
  if (categoryId == null || categoryId === GENERAL_CATEGORY) return GENERAL;
  if (categoryId === ALL_CATEGORY) return ALL;
  const category = categories.find(c => c.id === categoryId);
  const slot = Number(category?.color_slot) > 0 && Number.isSafeInteger(Number(category.color_slot))
    ? Number(category.color_slot) : stableFallbackSlot(categoryId);
  if (slot <= PALETTE.length) return PALETTE[slot - 1];
  // Golden-angle spacing extends the palette without a finite limit.
  const hue = ((slot - PALETTE.length - 1) * 137.507764 + 32) % 360;
  return {
    bg: `hsl(${hue.toFixed(2)} 76% 93%)`,
    border: `hsl(${hue.toFixed(2)} 44% 80%)`,
    ink: `hsl(${hue.toFixed(2)} 45% 28%)`,
  };
}

export function categoryCss(theme) {
  return `--category-bg:${theme.bg};--category-border:${theme.border};--category-ink:${theme.ink}`;
}

export function categoryName(categoryId, categories = []) {
  if (categoryId == null || categoryId === GENERAL_CATEGORY) return 'Общие';
  if (categoryId === ALL_CATEGORY) return 'Все';
  return categories.find(c => c.id === categoryId)?.name || 'Удалённая категория';
}

export function visibleShoppingItems(items, selectedCategory) {
  if (selectedCategory === ALL_CATEGORY) return items;
  if (selectedCategory === GENERAL_CATEGORY) return items.filter(item => item.category_id == null);
  return items.filter(item => item.category_id === selectedCategory);
}

export function targetCategoryForAdd(selectedCategory) {
  // The aggregate tab is not a real database category. New items entered
  // from that view go explicitly to the existing «Общие» list.
  return selectedCategory === ALL_CATEGORY ? GENERAL_CATEGORY : selectedCategory;
}

export function mayDeleteCategory(id) {
  return id !== ALL_CATEGORY && id !== GENERAL_CATEGORY;
}
