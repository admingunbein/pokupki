import { loadEnv } from 'vite';
import { configError } from '../src/config.js';
const env = { ...loadEnv('production', process.cwd(), 'VITE_'), ...process.env };
const error = configError(env.VITE_SUPABASE_URL || '', env.VITE_SUPABASE_PUBLISHABLE_KEY || '');
if (error) { console.error(error); process.exitCode=1; }
else console.log('Public Supabase configuration is valid.');
