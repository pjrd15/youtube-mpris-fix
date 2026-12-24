import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDeterministicZip } from './pack.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = path.join(ROOT_DIR, 'web-ext-artifacts');

const TOP_LEVEL_FILES = [
  'manifest.json',
  'package.json',
  'package-lock.json',
  'README.md',
  'PRIVACY.md',
  'AMO_SUBMISSION.md',
  'LICENSE',
];

const SOURCE_DIRECTORIES = ['icons', 'src', 'scripts', 'test'];

function collectDirectoryFiles(dirRel) {
  const dirAbs = path.join(ROOT_DIR, dirRel);
  const results = [];
  for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const childRel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectDirectoryFiles(childRel));
    } else if (entry.isFile()) {
      results.push(childRel);
    }
  }
  return results.sort();
}

function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));

  const relPaths = [...TOP_LEVEL_FILES];
  for (const dirRel of SOURCE_DIRECTORIES) {
    relPaths.push(...collectDirectoryFiles(dirRel));
  }

  const entries = relPaths.map((relPath) => {
    const absPath = path.join(ROOT_DIR, relPath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Missing required source archive file: ${relPath}`);
    }
    return {
      name: relPath,
      data: fs.readFileSync(absPath),
    };
  });

  const archive = createDeterministicZip(entries);
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  const outName = `youtube-mpris-fix-${manifest.version}-source.zip`;
  const outPath = path.join(ARTIFACTS_DIR, outName);
  fs.writeFileSync(outPath, archive);
  console.log(
    `Packed ${path.relative(ROOT_DIR, outPath)} (${archive.length} bytes, ${entries.length} files)`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
