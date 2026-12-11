import { defineConfig, loadEnv } from 'vite';
import { configError } from './src/config.js';

// The only Service Worker asset injection happens AFTER the Vite build in
// scripts/inject-sw-assets.js. A second injection here broke v7.3 builds.
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  const url = env.VITE_SUPABASE_URL || '';
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY || '';
  if (url || key) {
    const error = configError(url, key);
    if (error) throw new Error(error);
  }
  return { base: './', build: { target: 'safari16' } };
});
