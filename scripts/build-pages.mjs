import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

function httpsOrigin(input, name) {
  if (!input) return '';
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/') throw new Error(name + ' must be an HTTPS origin.');
  return url.origin;
}

const apiOrigin = httpsOrigin(process.env.VITE_API_URL, 'VITE_API_URL');
const websocketOrigin = httpsOrigin(process.env.VITE_BACKEND_URL || apiOrigin, 'VITE_BACKEND_URL');
const connections = [...new Set([apiOrigin, websocketOrigin, websocketOrigin.replace(/^https:/, 'wss:')].filter(Boolean))];
const source = resolve('public');
const out = resolve('dist');
await mkdir(out, { recursive: true });
for (const entry of await readdir(source, { withFileTypes: true })) {
  if (!entry.isFile() || ['index.html','app.js','matches.html','deployment.js','_headers'].includes(entry.name)) continue;
  await copyFile(resolve(source, entry.name), resolve(out, entry.name));
}
await copyFile(resolve(source, 'matches.html'), resolve(out, 'index.html'));
const headers = (await readFile(resolve(source, '_headers'), 'utf8')).replace('__BACKEND_CONNECTIONS__', connections.join(' '));
await writeFile(resolve(out, '_headers'), headers);
await writeFile(resolve(out, 'deployment.js'), 'export const apiOrigin = ' + JSON.stringify(apiOrigin) +
  ';\nexport const websocketOrigin = ' + JSON.stringify(websocketOrigin) + ';\n');
console.log('Static Pages build written to ' + out);
