import { defineConfig, loadEnv } from 'vite';
import { configError } from './src/config.js';
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  const url = env.VITE_SUPABASE_URL || '', key = env.VITE_SUPABASE_PUBLISHABLE_KEY || '';
  if (url || key) {
    const error = configError(url, key);
    if (error) throw new Error(error);
  }
  // The offline build post-step owns SW precaching and cache versioning.
  return { base: './', build: { target: 'safari16' } };
});
