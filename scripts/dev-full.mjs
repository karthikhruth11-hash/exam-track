/**
 * Starts both the local Node AI backend (127.0.0.1:8787) and Vite dev server (localhost:5173)
 * together so /api/* endpoints remain connected in one command without port conflicts.
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';

const AI_PORT = Number(process.env.AI_SERVER_PORT || 8787);
const VITE_PORT = 5173;
const VITE_BIN = path.join(process.cwd(), 'node_modules', 'vite', 'bin', 'vite.js');

function isPortListening(port, hosts = ['127.0.0.1']) {
  return Promise.all(
    hosts.map(
      (host) =>
        new Promise((resolve) => {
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
        }),
    ),
  ).then((results) => results.some(Boolean));
}

async function main() {
  const [aiAlreadyRunning, viteAlreadyRunning] = await Promise.all([
    isPortListening(AI_PORT, ['127.0.0.1']),
    isPortListening(VITE_PORT, ['127.0.0.1', '::1']),
  ]);

  let aiChild = null;
  if (!aiAlreadyRunning) {
    aiChild = spawn(process.execPath, ['server/ai-server.mjs'], {
      stdio: 'inherit',
      env: process.env,
    });
    aiChild.on('exit', (code) => {
      if (code && code !== 0 && viteAlreadyRunning) {
        process.exit(code);
      }
      if (code && code !== 0) {
        console.error(`[dev-full] Local AI backend exited unexpectedly with code ${code}.`);
      }
    });
  } else {
    console.log(`[dev-full] Reusing active local AI backend on http://127.0.0.1:${AI_PORT}.`);
  }

  if (viteAlreadyRunning) {
    console.log(`[dev-full] Reusing active Vite dev server on http://localhost:${VITE_PORT}.`);
    if (!aiChild) {
      return;
    }
    const stopAi = (signal = 'SIGTERM') => {
      if (!aiChild.killed) {
        aiChild.kill(signal);
      }
      process.exit(0);
    };
    process.on('SIGINT', () => stopAi('SIGINT'));
    process.on('SIGTERM', () => stopAi('SIGTERM'));
    return;
  }

  const viteArgs = [VITE_BIN, ...process.argv.slice(2)];
  const viteChild = spawn(process.execPath, viteArgs, {
    stdio: 'inherit',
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
