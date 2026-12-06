import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pluginTarget = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'conversation-manager');
const makePackage = process.argv.includes('--package');

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function countFilesAndBytes(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countFilesAndBytes(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += fs.statSync(full).size;
    }
  }
  return { files, bytes };
}

const builtServer = path.join(repoRoot, 'dist', 'server.mjs');
if (!fs.existsSync(builtServer)) {
  throw new Error('Missing dist/server.mjs. Run `npm run build` first.');
}

fs.mkdirSync(pluginTarget, { recursive: true });

// Remove legacy dist/ subfolder from deployed target so only flat 4-file plugin remains
const legacyDist = path.join(pluginTarget, 'dist');
if (fs.existsSync(legacyDist)) {
  fs.rmSync(legacyDist, { recursive: true, force: true });
}

copyRecursive(path.join(repoRoot, 'plugin'), pluginTarget);
fs.copyFileSync(builtServer, path.join(pluginTarget, 'server.mjs'));

const summary = countFilesAndBytes(pluginTarget);
console.log(
  `Deployed conversation-manager (${summary.files} files, ${(summary.bytes / 1024).toFixed(1)} KB) -> ${pluginTarget}`,
);

if (makePackage) {
  const pkgPath = path.join(repoRoot, 'dist', 'conversation-manager-bundle.zip');
  const tarExe =
    process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar';
  execFileSync(tarExe, ['-a', '-cf', pkgPath, '-C', pluginTarget, '.']);
  const pkgSize = fs.statSync(pkgPath).size;
  console.log(`Packaged portable bundle (${(pkgSize / 1024).toFixed(1)} KB) -> ${pkgPath}`);
}
