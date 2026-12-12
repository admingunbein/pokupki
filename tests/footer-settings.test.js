import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
const html = await readFile(new URL('../index.html',import.meta.url), 'utf8');
const app = await readFile(new URL('../src/app.js',import.meta.url), 'utf8');
const css = await readFile(new URL('../src/style.css',import.meta.url), 'utf8');

test('only one small gear replaces the visible offline alert and old footer headers', () => {
  assert.match(html,/id="settings-toggle"[^>]*aria-label="Настройки" aria-expanded="false"/);
  assert.match(html,/id="settings-panel"[^>]*hidden/);
  assert.doesNotMatch(html,/<summary>Как установить на iPhone<\/summary>/);
  assert.doesNotMatch(html,/class="footer-meta"/);
  assert.doesNotMatch(app,/notice\('Связи с сервером пока нет/);
  assert.match(css,/#help-area \.settings-toggle\{width:44px;height:44px/);
});

test('menu retains both push actions, installation instructions and connection diagnostics', () => {
  for(const id of ['settings-notifications','settings-install','settings-connection','push-enable','push-disable','push-status','connection-label','connection-details']) {
    assert.match(html,new RegExp(`id="${id}"`));
  }
  assert.match(app,/setSettingsOpen\(settingsPanel.hidden\)/);
  assert.match(app,/event.key === 'Escape'/);
  assert.match(app,/enableShoppingPush/);
  assert.match(app,/disableShoppingPush/);
  assert.match(app,/connectivityInfo\(/);
  assert.match(app,/settings-offline-dot/);
});

test('category edges fade only as clipped; add button is never masked', () => {
  assert.match(app,/rail.scrollLeft > 2/);
  assert.match(app,/rail.scrollWidth - rail.scrollLeft - rail.clientWidth > 2/);
  assert.match(app,/addEventListener\('scroll', updateCategoryEdgeFades/);
  assert.match(css,/\.category-strip\.category-fade-left\.category-fade-right/);
  assert.match(html,/id="category-strip"/);
  assert.match(html,/\/div><button id="category-add"/);
});


test('settings menu flips below the gear when no list rows are present', () => {
  assert.match(app,/function positionSettingsPanel\(\)/);
  assert.match(app,/const openBelow = above < Math\.min\(settingsPanel\.scrollHeight, 320\) && below > above/);
  assert.match(app,/settingsAnchor\.classList\.toggle\('settings-open-below', openBelow\)/);
  assert.match(css,/\.footer-settings-anchor\.settings-open-below \.settings-panel\{top:calc\(100% \+ 9px\);bottom:auto\}/);
});
