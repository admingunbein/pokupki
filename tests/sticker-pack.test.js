import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chooseCelebrationSticker, availableCelebrationVariants, particleCharacter, stickerCacheKey, STICKER_ANIMATION_MS, fetchPrivateSticker, readCachedPrivateSticker, writeCachedPrivateSticker } from '../src/sticker-pack.js';

const app = await readFile(new URL('../src/app.js', import.meta.url),'utf8');
const html = await readFile(new URL('../index.html', import.meta.url),'utf8');
const css = await readFile(new URL('../src/style.css', import.meta.url),'utf8');
const vault = await readFile(new URL('../src/sticker-pack.js', import.meta.url),'utf8');
const loader = await readFile(new URL('../src/sticker-loader.js', import.meta.url),'utf8');
const workflow = await readFile(new URL('../.github/workflows/pages.yml', import.meta.url),'utf8');

test('three available stickers each occupy exactly one third of the random space', () => {
  assert.equal(chooseCelebrationSticker(['olya','vova','couple'], 0), 'olya');
  assert.equal(chooseCelebrationSticker(['olya','vova','couple'], 0.33332), 'olya');
  assert.equal(chooseCelebrationSticker(['olya','vova','couple'], 1/3), 'vova');
  assert.equal(chooseCelebrationSticker(['olya','vova','couple'], 0.66666), 'vova');
  assert.equal(chooseCelebrationSticker(['olya','vova','couple'], 2/3), 'couple');
  assert.equal(chooseCelebrationSticker(['olya','vova','couple'], 0.99999), 'couple');
  assert.equal(chooseCelebrationSticker(['couple','olya','vova'], 0.9), 'couple');
});
test('missing or unavailable private stickers are skipped without blank imagery', () => {
  assert.equal(chooseCelebrationSticker([],0.5), null);
  assert.equal(chooseCelebrationSticker(['olya'],0.85),'olya');
  assert.equal(chooseCelebrationSticker(['vova'],0.01),'vova');
  assert.equal(chooseCelebrationSticker(['couple'],0.99),'couple');
  assert.equal(chooseCelebrationSticker(['unexpected'],0.5),null);
  assert.equal(chooseCelebrationSticker(['olya','couple'],0.499999),'olya');
  assert.equal(chooseCelebrationSticker(['olya','couple'],0.5),'couple');
  assert.equal(chooseCelebrationSticker(['olya','vova','couple'],NaN),'olya');
});
test('different variants use exactly the requested particles', () => {
  assert.equal(particleCharacter('olya'),'♥');
  assert.equal(particleCharacter('vova'),'😊');
  assert.equal(particleCharacter('couple'),'★');
  assert.equal(STICKER_ANIMATION_MS,4800);
  assert.match(css,/celebration-emoji/);
  assert.match(css,/celebration-star/);
  assert.match(app,/variant === 'couple' \? 48/);
  assert.match(app, /'#ffcc42'/);
});
test('Vova comes in from the right and retreats without overlay blocking touch', () => {
  assert.match(css, /\.celebration-vova\{[^}]*right:/);
  assert.match(css, /@keyframes vova-celebrate/);
  assert.match(css, /rotate\(-7deg\)/);
  assert.match(css, /translate3d\(110%,0,0\)/);
  assert.match(css, /pointer-events:none!important/);
  assert.match(html, /class="celebration-vova"/);
});
test('couple sticker emerges from left, tilts toward center, returns left, and is touch transparent', () => {
  assert.match(css, /\.celebration-couple\{[^}]*left:/);
  assert.match(css, /@keyframes couple-celebrate/);
  assert.match(css, /translate3d\(-112%,0,0\)/);
  assert.match(css, /rotate\(7deg\)/);
  assert.match(css, /playing\[data-variant="couple"\] \.celebration-couple/);
  assert.match(css, /pointer-events:none!important/);
  assert.match(css, /couple-celebrate-reduced/);
  assert.match(html, /class="celebration-couple"/);
});
test('private URLs never embedded into HTML or GitHub Pages cache', () => {
  assert.doesNotMatch(html, /olya-sticker\.webp|vova-sticker\.webp|couple-sticker\.webp|supabase\.co\/storage/);
  assert.match(vault, /client\.storage\.from\(bucket\)\.download\(path\)/);
  assert.match(loader, /download\(client, bucket, objectPath\)/);
  assert.match(app, /warmPrivateStickerImages\(accountId\)/);
  assert.match(workflow, /VITE_PRIVATE_STICKER_BUCKET:/);
  assert.match(workflow, /VITE_PRIVATE_OLYA_OBJECT:/);
  assert.match(workflow, /VITE_PRIVATE_VOVA_OBJECT:/);
  assert.match(workflow, /VITE_PRIVATE_COUPLE_OBJECT:/);
  assert.match(app, /couple: import.meta.env.VITE_PRIVATE_COUPLE_OBJECT/);
  assert.match(loader, /Promise.all\(Object.entries\(paths\)/);
});
test('offline copy is stored account-scoped, not in the public service-worker cache', () => {
  const alice = stickerCacheKey('p','user-a','bucket','vova.webp');
  const bob = stickerCacheKey('p','user-b','bucket','vova.webp');
  assert.notEqual(alice,bob);
  assert.notEqual(stickerCacheKey('p','user-a','bucket','couple.webp'), alice);
  assert.match(vault, /indexedDB\.open/);
  assert.match(vault, /withStore\('readwrite'/);
  assert.match(loader, /if \(entry\?\.blob && !accepted\.has\(variant\)\)/);
  assert.match(app, /clearPrivateStickers\(\)/);
});
test('shop counters are not modified by remote notifications or sticker selection', () => {
  assert.match(app, /if \(result\.celebrate\) showPurchaseCelebration\(\)/);
  assert.match(app, /noteCheckedPurchases\(rows\.filter\(row => !row\.done\)\.length\)/);
  assert.doesNotMatch(vault, /set_shopping_done|setDone|setPickup/);
});

test('authenticated private Storage download returns only a valid image Blob', async () => {
  const valid = new Blob([new Uint8Array([0x52,0x49,0x46,0x46])],{type:'image/webp'});
  let requested = null;
  const client = {storage:{from(bucket){return {download:async path => {requested = [bucket,path];return {data:valid,error:null};}};}}};
  assert.equal(await fetchPrivateSticker(client,'private','vova.webp'),valid);
  assert.deepEqual(requested,['private','vova.webp']);
  assert.equal(await fetchPrivateSticker(null,'private','vova.webp'),null);
  assert.equal(await fetchPrivateSticker(client,'','vova.webp'),null);
  const denied={storage:{from(){return {download:async()=>({data:null,error:new Error('RLS denied')})};}}};
  assert.equal(await fetchPrivateSticker(denied,'private','vova.webp'),null);
  const invalid={storage:{from(){return {download:async()=>({data:new Blob(['<html>'],{type:'text/html'}),error:null})};}}};
  assert.equal(await fetchPrivateSticker(invalid,'private','vova.webp'),null);
});
test('offline sticker cache degrades gracefully if IndexedDB is unavailable', async () => {
  assert.equal(await readCachedPrivateSticker('not-stored'),null);
  assert.equal(await writeCachedPrivateSticker('not-stored',new Blob(['x'],{type:'image/webp'})),false);
});


test('fourth celebration is only available after BOTH private cutouts are loaded', () => {
  assert.deepEqual(availableCelebrationVariants(['olya','vova','couple']),['olya','vova','couple']);
  assert.deepEqual(availableCelebrationVariants(['olya','olya-gabi']),['olya']);
  assert.deepEqual(availableCelebrationVariants(['olya-gabi','vova-green']),['family']);
  assert.deepEqual(availableCelebrationVariants(['olya','vova','couple','olya-gabi','vova-green']),['olya','vova','couple','family']);
  assert.equal(chooseCelebrationSticker(availableCelebrationVariants(['olya-gabi']),0.9),null);
  assert.equal(chooseCelebrationSticker(availableCelebrationVariants(['vova-green']),0.9),null);
});
test('all four available animations have identical 25 percent lottery intervals', () => {
  const all = availableCelebrationVariants(['olya','vova','couple','olya-gabi','vova-green']);
  for(const [sample,result] of [[0,'olya'],[0.249999,'olya'],[0.25,'vova'],[0.499999,'vova'],[0.5,'couple'],[0.749999,'couple'],[0.75,'family'],[0.99999,'family']]){
    assert.equal(chooseCelebrationSticker(all,sample),result);
  }
  assert.equal(particleCharacter('family'),'');
});
test('family uses separate private cutouts from left and right with one shared confetti overlay',()=>{
  assert.match(html,/class="celebration-olya-gabi"/);
  assert.match(html,/class="celebration-vova-green"/);
  assert.match(css,/\.celebration-olya-gabi\{[^}]*left:-62vw/);
  assert.match(css,/\.celebration-vova-green\{[^}]*right:-90vw/);
  assert.match(css,/@keyframes family-olya-gabi-celebrate/);
  assert.match(css,/@keyframes family-vova-green-celebrate/);
  assert.match(css,/\.purchase-celebration\.playing\[data-variant="family"\] \.celebration-olya-gabi/);
  assert.match(css,/\.purchase-celebration\.playing\[data-variant="family"\] \.celebration-vova-green/);
  assert.match(css,/\.celebration-confetti\{[^}]*background:var\(--heart-color\)/);
  assert.match(css,/pointer-events:none!important/);
  assert.match(app,/variant === 'family' \? 62/);
  assert.match(app,/variant === 'family' \? 'celebration-heart celebration-confetti'/);
  assert.match(css,/family-left-reduced/);
  assert.match(css,/family-right-reduced/);
  assert.match(app,/chooseCelebrationSticker\(availableCelebrationVariants\(loadedStickers\)\)/);
});
test('private Supabase object variables for the family stickers are wired, with no public image URLs',()=>{
  assert.match(app,/VITE_PRIVATE_OLYA_GABI_OBJECT/);
  assert.match(app,/VITE_PRIVATE_VOVA_GREEN_OBJECT/);
  assert.match(workflow,/VITE_PRIVATE_OLYA_GABI_OBJECT/);
  assert.match(workflow,/VITE_PRIVATE_VOVA_GREEN_OBJECT/);
  assert.doesNotMatch(html,/\.webp|storage\/v1\/object/);
  assert.doesNotMatch(css,/\.webp|storage\/v1\/object/);
});


test('fifth roadtrip sticker joins the same lottery only after its private image is available', () => {
  const four = ['olya','vova','couple','olya-gabi','vova-green'];
  const previous = availableCelebrationVariants(four);
  assert.deepEqual(previous,['olya','vova','couple','family']);
  assert.deepEqual(availableCelebrationVariants(['roadtrip']),['roadtrip']);
  assert.deepEqual(availableCelebrationVariants([...four,'roadtrip']),['olya','vova','couple','family','roadtrip']);
  assert.equal(chooseCelebrationSticker(previous,.9999),'family');
  const five = availableCelebrationVariants([...four,'roadtrip']);
  for(const [sample,result] of [
    [0,'olya'],[.19999,'olya'],[.2,'vova'],[.39999,'vova'],
    [.4,'couple'],[.59999,'couple'],[.6,'family'],[.79999,'family'],
    [.8,'roadtrip'],[.99999,'roadtrip']]) {
    assert.equal(chooseCelebrationSticker(five,sample),result);
  }
  assert.equal(particleCharacter('roadtrip'),'');
});

test('roadtrip uses a private image and a continuously linear left-to-right drive', () => {
  assert.match(html,/class="celebration-roadtrip-vehicle"/);
  assert.match(html,/class="celebration-roadtrip" alt="" decoding="async"/);
  assert.match(html,/id="celebration-money-trail"/);
  assert.match(css,/\.purchase-celebration\.playing\[data-variant="roadtrip"\] \.celebration-roadtrip-vehicle\{[^}]*animation:roadtrip-drive 4\.8s linear both/);
  assert.match(css,/@keyframes roadtrip-drive\{\s*0%\{transform:translate3d\(-110%,0,0\)\}\s*100%\{transform:translate3d\(calc\(100vw \+ 8%\),0,0\)\}/);
  assert.match(css,/@keyframes roadtrip-bob/);
  assert.match(css,/rotate\(-\.65deg\)/);
  assert.match(css,/rotate\(\.65deg\)/);
  assert.doesNotMatch(css,/@keyframes roadtrip-drive[^}]*?(?:25%|50%|75%)/);
});

test('money falls from behind the cutout rather than raining across faces', () => {
  assert.match(css,/\.celebration-money-trail\{[^}]*z-index:0/);
  assert.match(css,/\.celebration-roadtrip\{[^}]*z-index:2/);
  assert.match(css,/\.celebration-banknote\{[^}]*bottom:var\(--emit-y\)/);
  assert.match(css,/@keyframes roadtrip-money-fall/);
  assert.match(css,/calc\(-55vw - var\(--lag\)\)/);
  assert.match(app,/if \(variant === 'roadtrip'\) \{/);
  assert.match(app,/billCount = 34/);
  assert.match(app,/bill\.textContent = '₽'/);
  assert.match(app,/moneyTrail\.append\(moneyFragment\)/);
  assert.match(app,/\$\('celebration-money-trail'\)\?\.replaceChildren\(\)/);
  assert.match(css,/\.purchase-celebration,\.purchase-celebration \*\{pointer-events:none!important\}/);
});

test('new private roadtrip sticker never becomes a public bundled asset', () => {
  assert.match(app,/roadtrip: import\.meta\.env\.VITE_PRIVATE_ROADTRIP_OBJECT/);
  assert.match(workflow,/VITE_PRIVATE_ROADTRIP_OBJECT: \$\{\{ vars\.VITE_PRIVATE_ROADTRIP_OBJECT \}\}/);
  assert.match(loader,/download\(client, bucket, objectPath\)/);
  assert.doesNotMatch(html,/roadtrip\.webp|storage\/v1\/object/);
  assert.doesNotMatch(css,/roadtrip\.webp/);
});
