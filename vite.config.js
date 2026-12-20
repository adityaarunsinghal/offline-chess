import { defineConfig } from 'vite';

// Match the Android 14 emulator's system WebView as well as current Chrome.
export default defineConfig({ build: { target: 'chrome100' } });
