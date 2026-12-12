import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/style.css', import.meta.url), 'utf8');
const app = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');

test('add-category button has a stable accessible name and no off-center font glyph', () => {
  assert.match(html, /id="category-add"[^>]*aria-label="Добавить категорию"[^>]*><\/button>/);
  assert.doesNotMatch(html, /id="category-add"[^>]*>[^<]*[+＋]/);
  assert.match(app, /\$\('category-add'\)\.addEventListener\('click'/);
});
test('the plus is drawn with two absolutely centered equal strokes', () => {
  assert.match(css, /\.category-add\{[^}]*position:relative;[^}]*padding:0;/);
  assert.match(css, /\.category-add::before,\.category-add::after\{[^}]*left:50%;top:50%;width:17px;height:2px;[^}]*transform:translate\(-50%,-50%\)/);
  assert.match(css, /\.category-add::after\{transform:translate\(-50%,-50%\) rotate\(90deg\)\}/);
  assert.match(css, /\.category-add\{flex:0 0 46px;min-width:46px;height:46px;min-height:46px/);
});
