import { access, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const output = path.join(root, 'cloudflare', 'public');
await copyFile(path.join(root, 'legacy', 'csv.mjs'), path.join(output, 'csv.mjs'));
for (const file of ['index.html', 'app.js', 'styles.css', 'favicon.svg']) {
  await access(path.join(output, file));
}
process.stdout.write('Cloudflare dashboard assets are ready; preserving the Cloudflare-specific account and privacy UI.\n');
