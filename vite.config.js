import { defineConfig, loadEnv } from 'vite';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { configError } from './src/config.js';
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  const url = env.VITE_SUPABASE_URL || '', key = env.VITE_SUPABASE_PUBLISHABLE_KEY || '';
  if (url || key) {
    const error = configError(url, key);
    if (error) throw new Error(error);
  }
  return {
  base: './', build: { target: 'safari16' },
  plugins: [{
    name:'precache-built-shell',
    closeBundle() {
      const assets = readdirSync('dist/assets').filter(name => /\.(js|css)$/.test(name)).map(name => './assets/' + name);
      const sw = readFileSync('public/sw.js','utf8').replace('/* BUILD_ASSETS */', assets.map(name => ', ' + JSON.stringify(name)).join(''));
      writeFileSync('dist/sw.js', sw);
    }
  }]
  };
});
