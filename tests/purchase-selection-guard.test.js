import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldSuppressPurchaseSelection, suppressNativePurchaseSelection } from '../src/purchase-selection-guard.js';

const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

function target(insidePurchase) {
  return { closest: selector => {
    const targets = selector.split(', ');
    for (const scope of ['#shopping .buy-page .buy-item', '#shopping .buy-page .done-item-row', '#pickup-floating', '#pickup-drop']) {
      assert.ok(targets.includes(scope), `missing selection guard: ${scope}`);
    }
    assert.equal(targets.length,4);
    return insidePurchase ? {className:'buy-item'} : null;
  }};
}

for (const eventType of ['selectstart', 'contextmenu', 'dragstart']) {
  test(`${eventType} is prevented on shopping row and its nested text`, () => {
    let prevented = 0;
    assert.equal(suppressNativePurchaseSelection({type:eventType, target:target(true), cancelable:true,
      preventDefault(){prevented++;}}), true);
    assert.equal(prevented, 1);
  });
  test(`${eventType} is allowed in forms, tasks and category controls`, () => {
    let prevented = 0;
    assert.equal(suppressNativePurchaseSelection({type:eventType, target:target(false), cancelable:true,
      preventDefault(){prevented++;}}), false);
    assert.equal(prevented, 0);
  });
}

test('guard is safe for missing/non-element targets and non-cancelable events', () => {
  assert.equal(shouldSuppressPurchaseSelection(null),false);
  assert.equal(shouldSuppressPurchaseSelection({nodeType:3}),false);
  assert.equal(suppressNativePurchaseSelection({target:target(true),cancelable:false,
    preventDefault(){throw Error('non-cancelable');}}),true);
});

test('CSS disables blue selection and iOS callout on nested item text but not forms', () => {
  assert.match(css, /#shopping \.buy-page \.buy-item \*,/);
  assert.match(css, /#shopping \.buy-page \.done-item-row \*/);
  assert.match(css, /-webkit-user-select:none!important/);
  assert.match(css, /-webkit-touch-callout:none/);
  assert.doesNotMatch(css, /(?:input|textarea)\s*\{[^}]*user-select:none/m);
});

test('native default prevention is capture-only; no touchstart preventDefault added', () => {
  assert.match(app, /for \(const type of \['selectstart', 'contextmenu', 'dragstart'\]\)/);
  assert.match(app, /document\.addEventListener\(type, suppressNativePurchaseSelection, \{capture:true\}\)/);
  assert.match(app, /const PICKUP_HOLD_MS = 350/);
  assert.match(app, /document\.addEventListener\('touchmove',event=>/);
  assert.match(app, /\},\{passive:false,capture:true\}\)/);
});
