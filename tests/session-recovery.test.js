import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionRecovery } from '../src/session-recovery.js';

function harness(getSession, initiallyStored = true) {
  let stored = initiallyStored;
  const modes = [], users = [], timers = new Map();
  let sequence = 0;
  const recovery = createSessionRecovery({
    auth: { getSession },
    hasStoredSession: () => stored,
    onUser: user => users.push(user?.id || null),
    onMode: mode => modes.push(mode),
    schedule: fn => { const id = ++sequence; timers.set(id, fn); return id; },
    cancel: id => timers.delete(id),
  });
  return { recovery, modes, users, timers, setStored: v => { stored = v; },
    async tick() {
      const run = [...timers.values()];
      timers.clear();
      for (const fn of run) fn();
      await new Promise(resolve => setImmediate(resolve));
    } };
}

test('saved session opens list with no password prompt', async () => {
  const v = harness(async () => ({ data:{ session:{user:{id:'vova'}} }, error:null }));
  await v.recovery.restore();
  assert.equal(v.recovery.mode, 'signed-in');
  assert.deepEqual(v.users, ['vova']);
  assert.deepEqual(v.modes, ['restoring','signed-in']);
});

test('new user with no session gets login after restoration completes', async () => {
  const v = harness(async () => ({ data:{session:null},error:null }), false);
  await v.recovery.restore();
  assert.equal(v.recovery.mode,'login');
  assert.deepEqual(v.users,[null]);
});

test('transient error retries without logging out or prompting for password', async () => {
  let n = 0;
  const v = harness(async () => (++n === 1
    ? {data:{session:null},error:Error('Network unreachable')}
    : {data:{session:{user:{id:'olya'}}},error:null}));
  await v.recovery.restore();
  assert.equal(v.recovery.mode,'retry');
  assert.deepEqual(v.users, []);
  assert.equal(v.timers.size, 1);
  await v.tick();
  assert.equal(v.recovery.mode,'signed-in');
  assert.deepEqual(v.users, ['olya']);
});

test('empty INITIAL_SESSION does not override pending restoration', async () => {
  let resolveSession;
  const v = harness(() => new Promise(resolve => { resolveSession = resolve; }));
  const task = v.recovery.restore();
  v.recovery.handleAuthEvent('INITIAL_SESSION', null);
  assert.equal(v.recovery.mode,'restoring');
  resolveSession({data:{session:{user:{id:'vova'}}},error:null});
  await task;
  assert.equal(v.recovery.mode,'signed-in');
});

test('SIGNED_IN beats an older asynchronous getSession failure', async () => {
  let resolveSession;
  const v = harness(() => new Promise(resolve => { resolveSession = resolve; }));
  const task = v.recovery.restore();
  v.recovery.handleAuthEvent('SIGNED_IN', {user:{id:'vova'}});
  resolveSession({data:{session:null},error:Error('Old network error')});
  await task;
  assert.equal(v.recovery.mode,'signed-in');
  assert.deepEqual(v.users,['vova']);
  assert.equal(v.timers.size, 0);
});

test('SIGNED_OUT revokes access and beats stale session restore', async () => {
  let resolveSession;
  const v = harness(() => new Promise(resolve => { resolveSession = resolve; }));
  const task = v.recovery.restore();
  v.recovery.handleAuthEvent('SIGNED_OUT', null);
  resolveSession({data:{session:{user:{id:'old'}}},error:null});
  await task;
  assert.equal(v.recovery.mode,'login');
  assert.deepEqual(v.users,[null]);
});

test('manual login offered on recovery error cancels automatic retry', async () => {
  const v = harness(async () => {throw Error('Network');});
  await v.recovery.restore();
  assert.equal(v.timers.size,1);
  v.recovery.requestLogin();
  assert.equal(v.recovery.mode,'login');
  assert.equal(v.timers.size,0);
  v.recovery.acceptUser({id:'olya'});
  assert.equal(v.recovery.mode,'signed-in');
  assert.deepEqual(v.users,['olya']);
});

test('stored credentials unresolved but not deleted allow retry instead of sign out', async () => {
  const v = harness(async () => ({ data:{session:null},error:null }),true);
  await v.recovery.restore();
  assert.equal(v.recovery.mode,'retry');
  assert.deepEqual(v.users,[]);
});
