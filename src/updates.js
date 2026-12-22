// Check for updates, in the Android APK published on GitHub. GitHubUpdater.java does the work and
// adds window.OfflineChessUpdates; this module shows its progress under About in Settings and
// passes on taps. Without that bridge, in the browser edition and the Google Play build, it shows
// nothing. To remove the feature, see the note at the top of GitHubUpdater.java.
import './updates.css';

const bridge = () => window.OfflineChessUpdates;
const actions = new Set(['check', 'install', 'allowInstalls']);

/** Whether this installation can check for updates itself. */
export const canCheckForUpdates = () => typeof bridge()?.check === 'function';

let latest = null;
function current() {
  if (!latest) {
    try {
      latest = JSON.parse(bridge().state());
    } catch {
      latest = { state: 'idle' };
    }
  }
  return latest;
}

window.addEventListener('offlinechess-update', event => {
  const detail = event.detail;
  latest = detail && typeof detail.state === 'string' ? detail : { state: 'idle' };
  for (const block of document.querySelectorAll('.updates')) paint(block);
});

const megabytes = bytes => (Math.max(0, Number(bytes) || 0) / 1048576)
  .toLocaleString('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' MB';

const failures = {
  offline: 'Could not reach GitHub. Check your internet connection and try again.',
  server: 'GitHub did not answer as expected. Try again later.',
  mismatch: 'The download did not match the published release, so nothing was installed.',
  storage: 'There is not enough free space on this device for the update.',
  settings: 'Android’s setting for installing apps could not be opened.',
};

// What the block says in each state, and what its main button does. A button without an action
// stays focusable but does nothing, so focus is not lost while work is under way.
function view(state) {
  const version = typeof state.version === 'string' ? state.version : '';
  switch (state.state) {
    case 'checking':
      return { text: 'Checking GitHub for a newer version…', label: 'Check for updates' };
    case 'current':
      return { text: 'You have the newest version.', label: 'Check for updates', action: 'check' };
    case 'available':
      return { text: `Version ${version} is available (${megabytes(state.size)}).`,
        label: 'Download and install', action: 'install', primary: true, more: true };
    case 'downloading': {
      const percent = state.size > 0 ? Math.min(100, Math.floor(100 * state.received / state.size)) : 0;
      return { text: `Downloading version ${version}… ${percent}%`, label: 'Download and install', primary: true };
    }
    case 'verifying':
      return { text: 'Checking the download…', label: 'Download and install', primary: true };
    case 'permission':
      return state.denied
        ? { text: 'Offline Chess is still not allowed to install apps, so nothing was installed.',
          label: 'Open Android settings', action: 'allowInstalls', primary: true }
        : { text: 'Android asks you once to let Offline Chess install its updates. Turn on Allow from this source, then come back here.',
          label: 'Open Android settings', action: 'allowInstalls', primary: true };
    case 'confirming':
      return { text: 'Confirm the update in Android’s window. Offline Chess closes while it updates, so open it again afterwards. Your games are kept.',
        label: 'Install update', action: 'install', primary: true };
    case 'cancelled':
      return { text: 'The update was not installed.', label: 'Install update', action: 'install', primary: true, more: true };
    case 'installed':
      return { text: `Version ${version} is installed.`, label: 'Check for updates', action: 'check' };
    case 'failed': {
      const action = state.during === 'install' ? 'install' : 'check';
      const fallback = action === 'install' ? 'The update could not be installed.' : 'Could not check for updates. Try again later.';
      return { text: failures[state.reason] || fallback, label: 'Try again', action };
    }
    default:
      return { text: '', label: 'Check for updates', action: 'check' };
  }
}

function paint(block) {
  const { text, label, action, primary, more } = view(current());
  const main = block.querySelector('[data-updates="main"]');
  const notes = block.querySelector('[data-updates="notes"]');
  const status = block.querySelector('.updates-status');
  main.textContent = label;
  main.dataset.action = action || '';
  main.classList.toggle('primary', Boolean(primary));
  if (action) main.removeAttribute('aria-disabled');
  else main.setAttribute('aria-disabled', 'true');
  notes.hidden = !more;
  // The status line stays in place while empty, so a screen reader hears each change.
  status.textContent = text;
}

function button(text, role) {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'button small';
  node.dataset.updates = role;
  node.textContent = text;
  return node;
}

/** The Check for updates block for About, or null where the app cannot update itself. */
export function renderUpdates() {
  if (!canCheckForUpdates()) return null;
  const block = document.createElement('div');
  block.className = 'updates';
  const row = document.createElement('div');
  row.className = 'updates-actions';
  const main = button('Check for updates', 'main');
  main.onclick = () => {
    const action = main.dataset.action;
    if (actions.has(action)) bridge()[action]();
  };
  const notes = button('What’s new', 'notes');
  notes.onclick = () => bridge().openReleasePage();
  row.append(main, notes);
  const status = document.createElement('p');
  status.className = 'field-note updates-status';
  status.setAttribute('role', 'status');
  block.append(row, status);
  paint(block);
  return block;
}
