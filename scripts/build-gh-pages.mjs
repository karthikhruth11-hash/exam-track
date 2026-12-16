import { spawnSync } from 'node:child_process';
import process from 'node:process';

const repoBase = process.env.VITE_BASE_PATH || '/exam-track/';
const env = { ...process.env, VITE_BASE_PATH: repoBase };

const result = spawnSync('npx', ['vite', 'build'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env,
});

process.exit(result.status ?? 1);
