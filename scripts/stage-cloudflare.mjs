import fs from 'node:fs';
import path from 'node:path';
// Vinext prefixes emitted JS/CSS assets itself; public assets need the same mount.
const source = 'dist/client',
  target = 'dist-cloudflare',
  mount = target + '/amtrak-map';
fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(source, target, { recursive: true });
fs.mkdirSync(mount, { recursive: true });
const html = fs.existsSync(source + '/index.html')
  ? source + '/index.html'
  : source + '/amtrak-map.html';
fs.copyFileSync(html, mount + '/index.html');
fs.cpSync(source + '/data', mount + '/data', { recursive: true });
fs.copyFileSync(source + '/favicon.svg', mount + '/favicon.svg');
fs.copyFileSync(source + '/favicon.png', mount + '/favicon.png');
if (fs.existsSync(source + '/amtrak-map.rsc'))
  fs.copyFileSync(source + '/amtrak-map.rsc', mount + '/index.rsc');
const doc = fs.readFileSync(mount + '/index.html', 'utf8');
for (const match of doc.matchAll(/(?:src|href)="(\/[^"?#]+)"/g)) {
  if (!match[1].startsWith('/amtrak-map/'))
    throw Error('Asset escapes mount: ' + match[1]);
  if (!fs.existsSync(path.join(target, match[1])))
    throw Error('Missing mounted asset: ' + match[1]);
}
console.log('Verified Cloudflare /amtrak-map HTML, data, and asset paths.');
