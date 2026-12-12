import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
function declarations(selector) {
  // Match just the canonical rules, not the responsive overrides.
  const literal = selector.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${literal}\\{([^}]*)\\}`, 'm'));
  assert.ok(match, `${selector} missing`);
  return Object.fromEntries(match[1].split(';').filter(part => part.includes(':')).map(part => {
    const pos = part.indexOf(':');
    return [part.slice(0,pos).trim(), part.slice(pos+1).trim()];
  }));
}

test('all side stickers are generously scaled and their straight bottoms hidden beyond viewport', () => {
  const solo = declarations('.celebration-vova');
  const left = declarations('.celebration-olya-gabi');
  const right = declarations('.celebration-vova-green');
  const couple = declarations('.celebration-couple');
  for(const [name,props] of [['solo',solo],['family left',left],['family right',right],['couple',couple]]) {
    assert.match(props.bottom, /^-\d+dvh$/, `${name} bottom should be outside viewport`);
    assert.equal(props['max-width'], 'none');
    assert.equal(props.height, 'auto');
  }
  assert.equal(solo.width,'148vw');
  assert.equal(left.width,'140vw');
  assert.equal(right.width,'172vw');
  assert.equal(couple.width,'115vw');
  assert.equal(solo.right,'-78vw');
  assert.equal(left.left,'-62vw');
  assert.equal(right.right,'-90vw');
});

test('Vova never covers Olya or Gabi in the shared scene, even if silhouettes approach each other', () => {
  const left = declarations('.celebration-olya-gabi');
  const right = declarations('.celebration-vova-green');
  assert.ok(Number(left['z-index']) > Number(right['z-index']));
  // Side offsets keep both heads near their respective edges, not at center.
  assert.match(css, /family-olya-gabi-celebrate 4\.8s/);
  assert.match(css, /family-vova-green-celebrate 4\.8s/);
  assert.match(css, /overflow:hidden;pointer-events:none;z-index:3000/);
});

test('short screen and tablet sizes preserve the phone composition without capturing touch', () => {
  assert.match(css, /@media \(min-width:600px\)/);
  assert.match(css, /\.purchase-celebration,\.purchase-celebration \*\{pointer-events:none!important\}/);
  assert.match(css, /\.purchase-celebration\.playing\[data-variant="family"\] \.celebration-olya-gabi/);
});
