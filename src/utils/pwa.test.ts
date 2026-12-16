import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 33, `${filePath} is too small to be a valid PNG`);
  assert.deepEqual(buf.subarray(0, 8), PNG_SIGNATURE, `${filePath} does not have a valid PNG signature`);
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

test('public/manifest.webmanifest contains valid GitHub Pages subpath PWA configuration', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'public/manifest.webmanifest'), 'utf8');
  const manifest = JSON.parse(raw);

  assert.equal(manifest.name, 'SpotBacktest');
  assert.equal(manifest.short_name, 'SpotBacktest');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#0b0e11');
  assert.equal(manifest.theme_color, '#0b0e11');

  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  const icon192 = manifest.icons.find((i: { sizes: string }) => i.sizes === '192x192');
  const icon512 = manifest.icons.find((i: { sizes: string }) => i.sizes === '512x512');
  assert.deepEqual(icon192, {
    src: './icon-192.png',
    sizes: '192x192',
    type: 'image/png',
    purpose: 'any maskable',
  });
  assert.deepEqual(icon512, {
    src: './icon-512.png',
    sizes: '512x512',
    type: 'image/png',
    purpose: 'any maskable',
  });
});

test('public/icon-192.png and public/icon-512.png are valid binary PNG files with exact dimensions', () => {
  assert.deepEqual(readPngDimensions(path.join(ROOT, 'public/icon-192.png')), {
    width: 192,
    height: 192,
  });
  assert.deepEqual(readPngDimensions(path.join(ROOT, 'public/icon-512.png')), {
    width: 512,
    height: 512,
  });
});

test('index.html links relative manifest, apple-touch-icon, theme-color, and sw.js skips Binance APIs', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('rel="manifest" href="./manifest.webmanifest"'));
  assert.ok(html.includes('rel="apple-touch-icon" href="./icon-192.png"'));
  assert.ok(html.includes('name="theme-color" content="#0b0e11"'));

  const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
  assert.ok(sw.includes("addEventListener('install'"));
  assert.ok(sw.includes("addEventListener('activate'"));
  assert.ok(sw.includes("addEventListener('fetch'"));
  assert.ok(sw.includes('data-api.binance.vision'));
  assert.ok(sw.includes('api.binance.com'));
  assert.ok(!sw.includes('caches.open'));

  const mainTsx = fs.readFileSync(path.join(ROOT, 'src/main.tsx'), 'utf8');
  assert.ok(mainTsx.includes("navigator.serviceWorker.register('./sw.js')"));
});
