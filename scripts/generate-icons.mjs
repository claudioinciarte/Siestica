import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(scriptDir, '..', 'public', 'icons');
const launcherSvg = await readFile(path.join(iconsDir, 'icon-launcher.svg'));

const outputs = [
  { name: 'icon-192.png', size: 192 },
  { name: 'icon-512.png', size: 512 },
  { name: 'icon-maskable-512.png', size: 512 },
  { name: 'apple-touch-icon.png', size: 180 },
];

for (const { name, size } of outputs) {
  await sharp(launcherSvg)
    .resize(size, size)
    .png()
    .toFile(path.join(iconsDir, name));
  console.log(`Generated ${name} (${size}x${size})`);
}
