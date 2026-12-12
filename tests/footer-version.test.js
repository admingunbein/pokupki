import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

const files = await Promise.all(['index.html', 'src/app.js', 'src/style.css', 'package.json', 'package-lock.json']
  .map(async name => readFile(new URL(`../${name}`, import.meta.url), 'utf8')));
const [html, app, css, packageText, lockText] = files;
const info = JSON.parse(packageText);
const lock = JSON.parse(lockText);

test('removes all three swipe hints and their obsolete JS updater', () => {
  assert.doesNotMatch(html, /class="swipe-hint"/);
  assert.doesNotMatch(app, /swipe-hint|Смахните влево, чтобы открыть дела|Смахните влево к ПВЗ или вправо к покупкам|Смахните вправо, чтобы открыть дела/);
  assert.doesNotMatch(css, /\.swipe-hint/);
});
test('version sits under the small settings gear and its three options', () => {
  const gearIndex = html.indexOf('id="settings-toggle"');
  const menuIndex = html.indexOf('id="settings-panel"');
  const noticeIndex = html.indexOf('id="settings-notifications"');
  const installIndex = html.indexOf('id="settings-install"');
  const connectionIndex = html.indexOf('id="settings-connection"');
  const versionIndex = html.indexOf('id="app-version-number"');
  assert.ok(gearIndex < menuIndex && menuIndex < noticeIndex && noticeIndex < installIndex && installIndex < connectionIndex && connectionIndex < versionIndex);
  assert.match(html, /class="app-version"[^>]*>Версия <span id="app-version-number">8\.18<\/span>/);
});
test('version label is subtle and is driven by package version', () => {
  assert.match(css, /#help-area \.app-version\s*\{[^}]*font-size:12px;[^}]*font-weight:400;/);
  assert.match(app, /packageInfo\.version\.replace/);
  assert.equal(info.version, '8.18.0');
  assert.equal(lock.version, info.version);
  assert.equal(lock.packages[''].version, info.version);
});

test('removes explanatory paragraphs without changing the product, pickup, or help UI', () => {
  assert.doesNotMatch(html, /pickup-explainer|footer-note|Зажмите товар в «Что купить»|Списки общие для Вовы и Оли/);
  assert.doesNotMatch(app, /Зажмите покупку и коротко смахните вверх/);
  assert.doesNotMatch(css, /\.pickup-explainer|\.footer-note/);
  assert.match(html, /id="pickup-items"/);
  assert.match(html, /id="help-area"/);
  assert.match(app, /ПВЗ пока пуст/);
});
