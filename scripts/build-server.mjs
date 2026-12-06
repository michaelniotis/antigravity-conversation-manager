import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const htmlPath = path.join(repoRoot, 'dist', 'index.html');

if (!fs.existsSync(htmlPath)) {
  throw new Error(`Missing built UI HTML at ${htmlPath}. Run \`npm run build:ui\` first.`);
}

const htmlRaw = fs.readFileSync(htmlPath, 'utf8');
const htmlGzBase64 = zlib.gzipSync(Buffer.from(htmlRaw, 'utf8'), { level: 9 }).toString('base64');

await esbuild.build({
  entryPoints: [path.join(repoRoot, 'src', 'server', 'index.ts')],
  bundle: true,
  minify: true,
  treeShaking: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['node:sqlite'],
  outfile: path.join(repoRoot, 'dist', 'server.mjs'),
  define: {
    __EMBEDDED_APP_HTML_GZ__: JSON.stringify(htmlGzBase64),
  },
  logLevel: 'info',
});
