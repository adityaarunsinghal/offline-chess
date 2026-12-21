// Shows the saved appearance before the first paint. This is a classic script in <head>:
// the Content Security Policy blocks inline scripts, and a module would run only after the
// page is first drawn. src/theme.js keeps the page current from then on. The two files agree
// on the stored name, the header colors and the Android call, and a test holds them to it.
(() => {
  let choice = null;
  try { choice = localStorage.getItem('pocket-chess-appearance'); } catch { /* Follow the device. */ }
  const dark = choice === 'dark' || (choice !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1b2f4b' : '#152438');
  // The Android app colors the area behind its navigation bar to match.
  try { window.PocketChessAndroid?.setTheme?.(theme); } catch { /* The page does not depend on the app shell. */ }
})();
