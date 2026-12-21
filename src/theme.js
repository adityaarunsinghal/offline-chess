// Keeps the page in the chosen appearance: Light, Dark, or whichever the device asks for.
// public/theme-boot.js applies the same choice before the first paint. The two files agree
// on the stored name, the header colors and the Android call.
import { appearance, readPreference, storageKey } from './play-settings.js';

/** The header color in each theme. It also colors the browser or system bar above the app. */
export const themeColors = { light: '#152438', dark: '#1b2f4b' };

/** 'light' or 'dark' for a choice of 'system', 'light' or 'dark'. */
export function resolveTheme(choice, deviceIsDark) {
  return choice === 'dark' || (choice !== 'light' && deviceIsDark) ? 'dark' : 'light';
}

const device = () => window.matchMedia('(prefers-color-scheme: dark)');

/** Show the saved appearance now. Returns the theme in use. */
export function applyAppearance() {
  const theme = resolveTheme(readPreference(appearance), device().matches);
  const root = document.documentElement;
  // Already showing, and already reported to the Android app by whoever set it.
  if (root.dataset.theme === theme) return theme;
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[theme]);
  // The Android app colors the area behind its navigation bar to match.
  try { window.PocketChessAndroid?.setTheme?.(theme); } catch { /* The page does not depend on the app shell. */ }
  return theme;
}

/** Follow the device setting, and a choice made in another tab, while the page is open. */
export function watchAppearance() {
  applyAppearance();
  device().addEventListener('change', applyAppearance);
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === storageKey(appearance)) applyAppearance();
  });
}
