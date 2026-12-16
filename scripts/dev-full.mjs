/**
 * Starts both the local Node AI backend (127.0.0.1:8787) and Vite dev server (localhost:5173)
 * together so /api/* endpoints remain connected in one command without port conflicts.
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import process from 'node:process';

const AI_PORT = Number(process.env.AI_SERVER_PORT || 8787);

function isPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    socket.setTimeout(350);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function main() {
  const aiAlreadyRunning = await isPortListening(AI_PORT);
  let aiChild = null;

  if (!aiAlreadyRunning) {
    aiChild = spawn(process.execPath, ['server/ai-server.mjs'], {
      stdio: 'inherit',
      env: process.env,
    });
    aiChild.on('exit', (code) => {
      if (code && code !== 0) {
        console.error(`[dev-full] Local AI backend exited unexpectedly with code ${code}.`);
      }
    });
  } else {
    console.log(`[dev-full] Reusing active local AI backend on http://127.0.0.1:${AI_PORT}.`);
  }

  const viteArgs = ['vite', ...process.argv.slice(2)];
  const viteChild = spawn('npx', viteArgs, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: process.env,
  });

  const shutdown = (signal = 'SIGTERM') => {
    if (aiChild && !aiChild.killed) {
      aiChild.kill(signal);
    }
    if (!viteChild.killed) {
      viteChild.kill(signal);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  viteChild.on('exit', (code) => {
    if (aiChild && !aiChild.killed) {
      aiChild.kill('SIGTERM');
    }
    process.exit(code ?? 0);
  });
}

main();
