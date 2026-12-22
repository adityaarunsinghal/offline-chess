// The Android package contains these same files from its very first launch.
const native = Boolean(window.PocketChessAndroid);
const manifestMode = window.matchMedia('(display-mode: standalone)');
const status = {
  native,
  standalone: native || manifestMode.matches,
  offlineReady: native,
  canInstall: false,
  error: null,
};
const subscribers = new Set();
let deferredPrompt;
let registering = false;

// A sentence written for the person. The browser's own error text never reaches the screen.
class SetupProblem extends Error {}

function publish(next) {
  Object.assign(status, next);
  for (const subscriber of subscribers) subscriber({ ...status });
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredPrompt = event;
  publish({ canInstall: true });
});
window.addEventListener('appinstalled', () => {
  deferredPrompt = null;
  publish({ canInstall: false, standalone: true });
});
manifestMode.addEventListener('change', e => publish({ standalone: native || e.matches }));

export async function prepareOffline() {
  if (native || registering || status.offlineReady) return;
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    publish({ error: 'Offline setup needs HTTPS or localhost.' });
    return;
  }
  if (import.meta.env.DEV) {
    publish({ error: 'Use the production build for offline play.' });
    return;
  }
  registering = true;
  publish({ error: null });
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    if (!registration) throw new SetupProblem('This browser did not allow offline setup.');
    if (!registration.active) {
      const installing = registration.installing || registration.waiting;
      if (!installing) throw new SetupProblem('Offline setup did not start.');
      await new Promise((resolve, reject) => {
        function onChange() {
          if (installing.state === 'activated' || installing.state === 'redundant') {
            installing.removeEventListener('statechange', onChange);
            if (installing.state === 'activated') resolve();
            else reject(new SetupProblem('The download was interrupted. Reconnect and retry.'));
          }
        }
        installing.addEventListener('statechange', onChange);
        onChange();
      });
    }
    await navigator.serviceWorker.ready;
    publish({ offlineReady: true, error: null });
  } catch (error) {
    publish({ offlineReady: false, error: error instanceof SetupProblem ? error.message : 'Offline setup could not finish in this browser.' });
  } finally {
    registering = false;
  }
}

export function watchInstallation(listener) {
  subscribers.add(listener);
  listener({ ...status });
  void prepareOffline();
  return () => subscribers.delete(listener);
}

export async function promptInstall() {
  const prompt = deferredPrompt;
  if (!prompt) return false;
  deferredPrompt = null;
  publish({ canInstall: false });
  await prompt.prompt();
  return (await prompt.userChoice).outcome === 'accepted';
}
