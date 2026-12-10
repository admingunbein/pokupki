// Keep the sign-in form hidden until Supabase has finished restoring its persisted session.
// A transient storage/network/auth refresh error is not the same as signing out.
export function createSessionRecovery({ auth, hasStoredSession, onUser, onMode,
  schedule = setTimeout, cancel = clearTimeout }) {
  let revision = 0;
  let active = false;
  let retryTimer = null;
  let failedAttempts = 0;
  let currentMode = 'restoring';

  function show(mode) {
    currentMode = mode;
    onMode(mode);
  }
  function cancelRetry() {
    if (retryTimer !== null) cancel(retryTimer);
    retryTimer = null;
  }
  function acceptUser(nextUser) {
    revision++;
    active = false;
    failedAttempts = 0;
    cancelRetry();
    onUser(nextUser);
    show('signed-in');
  }
  function showLogin() {
    revision++;
    active = false;
    failedAttempts = 0;
    cancelRetry();
    onUser(null);
    show('login');
  }
  function retryLater() {
    show('retry');
    failedAttempts++;
    const delay = Math.min(30000, 2000 * 2 ** Math.min(failedAttempts - 1, 4));
    cancelRetry();
    retryTimer = schedule(() => { retryTimer = null; void restore(); }, delay);
  }
  async function restore() {
    if (active || currentMode === 'signed-in' || currentMode === 'login') return;
    cancelRetry();
    const attemptRevision = ++revision;
    active = true;
    show('restoring');
    try {
      const { data, error } = await auth.getSession();
      if (attemptRevision !== revision) return; // A newer auth event won the race.
      if (error) throw error;
      const restoredUser = data?.session?.user;
      if (restoredUser) {
        acceptUser(restoredUser);
      } else if (hasStoredSession()) {
        // A stored credential is present but couldn't be resolved. Never force a
        // password prompt without letting the user retry the restoration.
        retryLater();
      } else {
        // Supabase has conclusively found no session (or invalidated it).
        showLogin();
      }
    } catch {
      if (attemptRevision === revision) retryLater();
    } finally {
      if (attemptRevision === revision) active = false;
    }
  }
  function handleAuthEvent(event, session) {
    // INITIAL_SESSION(null) can arrive before getSession() has finished.
    // It does not prove that restoring the existing login failed.
    if (session?.user && ['INITIAL_SESSION', 'SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event)) {
      acceptUser(session.user);
    } else if (event === 'SIGNED_OUT') {
      showLogin();
    }
  }
  function retry() { if (currentMode === 'retry') void restore(); }
  function requestLogin() {
    // Explicit user choice after a recovery error. No sign-out is performed;
    // entering credentials will replace the session normally.
    revision++;
    active = false;
    cancelRetry();
    show('login');
  }
  return { restore, retry, requestLogin, handleAuthEvent, acceptUser,
    get mode() { return currentMode; } };
}
