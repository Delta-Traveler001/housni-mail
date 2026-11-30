import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const appDirectory = path.dirname(fileURLToPath(import.meta.url));
const appUrl = 'http://localhost:3000/';

async function isRunning() {
  try {
    const response = await fetch(`${appUrl}api/config`, { signal: AbortSignal.timeout(900) });
    return response.ok;
  } catch {
    return false;
  }
}

if (!(await isRunning())) {
  const server = spawn(process.execPath, [path.join(appDirectory, 'server.mjs')], {
    cwd: appDirectory,
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  server.unref();
}

let ready = false;
for (let attempt = 0; attempt < 30; attempt += 1) {
  if (await isRunning()) {
    ready = true;
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 400));
}

if (!ready) {
  process.stderr.write('Housni Mail could not start. Check the local Node.js installation and app configuration.\n');
  process.exitCode = 1;
} else if (process.platform === 'win32') {
  const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', appUrl], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  browser.unref();
} else {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const browser = spawn(opener, [appUrl], { detached: true, stdio: 'ignore' });
  browser.unref();
}
