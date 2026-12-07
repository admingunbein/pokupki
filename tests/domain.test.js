import test from 'node:test';
import assert from 'node:assert/strict';
import { parseItems, escapeHtml, makeStatusPayload } from '../src/domain.js';
import { configError } from '../src/config.js';
test('batch input preserves quantities, Unicode and repeated products', () => {
  assert.deepEqual(parseItems(' Молоко 2 л, хлеб\nяблоки  1 кг; хлеб, '), ['Молоко 2 л','хлеб','яблоки 1 кг','хлеб']);
});
test('input limits reject empty / oversized requests', () => {
  for (const text of [' , ;\n', 'x'.repeat(121), Array(51).fill('хлеб').join(',')]) assert.throws(() => parseItems(text));
  assert.equal(parseItems(Array(50).fill('хлеб').join(',')).length, 50);
});
test('untrusted product names cannot inject HTML or attributes', () => {
  assert.equal(escapeHtml('<img onerror="x">&\''), '&lt;img onerror=&quot;x&quot;&gt;&amp;&#39;');
});
test('batch status uses explicit desired state and expected server versions', () => {
  assert.deepEqual(makeStatusPayload([{id:'a',version:3,title:'хлеб'}], true, 'req'), {
    p_request_id:'req', p_done:true, p_changes:[{id:'a',version:3}]
  });
});
test('only public keys are accepted by the build', () => {
  const url='https://example.supabase.co';
  const jwt = role => 'header.' + btoa(JSON.stringify({role})) + '.signature';
  assert.equal(configError(url,'sb_publishable_'+'x'.repeat(40)),'');
  assert.equal(configError(url,jwt('anon')),'');
  for (const key of [jwt('service_role'),'sb_secret_'+'x'.repeat(40),'']) assert.ok(configError(url,key));
  assert.ok(configError('http://bad.example','sb_publishable_'+'x'.repeat(40)));
});
