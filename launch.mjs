import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.env.FDE_PORT ?? 8765);
const serverUrl = new URL(`http://127.0.0.1:${port}/`);

async function isReady() {
  try {
    const response = await fetch(new URL('api/status', serverUrl), {
      signal: AbortSignal.timeout(1000)
    });
    if (!response.ok) return false;
    const status = await response.json();
    return Array.isArray(status.courses) && 'chapterPractice' in status && 'external' in status;
  } catch {
    return false;
  }
}

async function launch() {
  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('Node.js 24 or newer is required.');
  }

  if (!(await isReady())) {
    const server = spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    let startupError;
    server.once('error', error => { startupError = error; });
    server.unref();

    const deadline = Date.now() + 10_000;
    while (!(await isReady())) {
      if (startupError) throw startupError;
      if (Date.now() >= deadline) {
        throw new Error(`FDE did not start on port ${port}. Run node server.mjs to see startup details.`);
      }
      await delay(200);
    }
  }

  console.log(serverUrl.href);
  if (process.platform === 'win32' && !process.argv.includes('--no-open')) {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', serverUrl.href], { windowsHide: true }, error => {
      if (error) {
        console.error(`Could not open the browser. Open ${serverUrl.href} manually.`);
        process.exitCode = 1;
      }
    });
  }
}

launch().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
