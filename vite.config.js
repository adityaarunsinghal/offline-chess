import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const { version } = JSON.parse(read('./package.json'));

// The game never goes online, so the app carries its own license and privacy policy as text
// it can show offline. Both are served from the repository's single copy.
const legalTexts = { '/licenses/GPL-3.0.txt': './LICENSE', '/licenses/privacy.txt': './PRIVACY.md' };
function bundleLegalTexts() {
  return {
    name: 'bundle-legal-texts',
    generateBundle() {
      for (const [url, file] of Object.entries(legalTexts)) {
        this.emitFile({ type: 'asset', fileName: url.slice(1), source: read(file) });
      }
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const file = legalTexts[request.url?.split('?')[0]];
        if (!file) return next();
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.end(read(file));
      });
    },
  };
}

export default defineConfig({
  // Match the Android 14 emulator's system WebView as well as current Chrome.
  build: { target: 'chrome100' },
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [bundleLegalTexts()],
});
