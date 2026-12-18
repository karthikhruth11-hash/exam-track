import { spawnSync } from 'node:child_process';
import process from 'node:process';

const repoBase = process.env.VITE_BASE_PATH || '/exam-track/';
const backendOrigin = process.env.VITE_API_BASE_URL || 'https://examtrack-portal.vercel.app';
const aiOrigin = process.env.VITE_AI_API_BASE || backendOrigin;
const env = {
  ...process.env,
  VITE_BASE_PATH: repoBase,
  VITE_API_BASE_URL: backendOrigin,
  VITE_AI_API_BASE: aiOrigin,
};

const result = spawnSync('npx', ['vite', 'build'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env,
});

process.exit(result.status ?? 1);
