import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const OUT_FILE = path.join(ROOT_DIR, 'dist', 'content.js');

/**
 * Explicit topological build order of ES modules under `src/`.
 * Keeping this order explicit ensures deterministic, readable, dependency-free output.
 */
const MODULE_PIPELINE = [
  { file: 'constants.js', symbol: 'Constants' },
  { file: 'url.js', symbol: 'Url' },
  { file: 'artwork.js', symbol: 'Artwork' },
  { file: 'metadata.js', symbol: 'Metadata' },
  { file: 'playback.js', symbol: 'Playback' },
  { file: 'scheduler.js', symbol: 'Scheduler' },
  { file: 'actions.js', symbol: 'Actions' },
  { file: 'extractors.js', symbol: 'Extractors' },
  { file: 'session-guard.js', symbol: 'SessionGuard' },
  { file: 'controller.js', symbol: 'Controller' },
  { file: 'main.js', symbol: 'Main' },
];

const SYMBOL_BY_FILE = new Map(MODULE_PIPELINE.map((entry) => [`./${entry.file}`, entry.symbol]));

const IMPORT_RE = /^import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?\s*$/gm;
const EXPORT_DECL_RE = /^export\s+(const|let|var|function|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;

function indentLines(code, spaces = 4) {
  const pad = ' '.repeat(spaces);
  return code
    .split('\n')
    .map((line) => (line.length > 0 ? `${pad}${line}` : ''))
    .join('\n');
}

function transformModule(file, symbol, knownExports) {
  const fullPath = path.join(SRC_DIR, file);
  const rawSource = fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n');

  const transformedImports = rawSource.replace(IMPORT_RE, (_match, specifiers, specifierPath) => {
    const depSymbol = SYMBOL_BY_FILE.get(specifierPath);
    if (!depSymbol) {
      throw new Error(`Unsupported import "${specifierPath}" in src/${file}`);
    }

    const depExports = knownExports.get(depSymbol);
    if (!depExports) {
      throw new Error(
        `Module src/${file} imports "${specifierPath}" before it appears in MODULE_PIPELINE`
      );
    }

    const bindings = specifiers
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const aliasMatch = part.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
        if (aliasMatch) {
          const [, importedName, localName] = aliasMatch;
          if (!depExports.has(importedName)) {
            throw new Error(`Symbol "${importedName}" is not exported by ${specifierPath} (imported in src/${file})`);
          }
          return `${importedName}: ${localName}`;
        }
        if (!depExports.has(part)) {
          throw new Error(`Symbol "${part}" is not exported by ${specifierPath} (imported in src/${file})`);
        }
        return part;
      });

    return `const { ${bindings.join(', ')} } = ${depSymbol};`;
  });

  if (/^\s*import\s/m.test(transformedImports)) {
    throw new Error(`Unhandled import statement remaining in src/${file}`);
  }

  const exportedNames = [];
  const body = transformedImports.replace(EXPORT_DECL_RE, (_match, kind, name) => {
    exportedNames.push(name);
    return `${kind} ${name}`;
  });

  if (/^\s*export\s/m.test(body)) {
    throw new Error(`Unhandled export statement remaining in src/${file}`);
  }

  knownExports.set(symbol, new Set(exportedNames));

  const trimmedBody = body.trim();
  const returnStatement =
    exportedNames.length > 0 ? `\n\nreturn {\n  ${exportedNames.join(',\n  ')},\n};` : '';

  return [
    `  // =========================================================================`,
    `  // src/${file}`,
    `  // =========================================================================`,
    `  const ${symbol} = (() => {`,
    indentLines(`${trimmedBody}${returnStatement}`, 4),
    `  })();`,
  ].join('\n');
}

export function buildBundleString() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));
  const knownExports = new Map();
  const sections = MODULE_PIPELINE.map(({ file, symbol }) =>
    transformModule(file, symbol, knownExports)
  );

  const output = [
    `/*!`,
    ` * ${manifest.name} v${manifest.version}`,
    ` * Built deterministically from src/ via scripts/build.mjs (unminified for review).`,
    ` * License: MIT`,
    ` */`,
    `(() => {`,
    `  'use strict';`,
    ``,
    sections.join('\n\n'),
    ``,
    `  void Main;`,
    `})();`,
    ``,
  ].join('\n');

  // Verify bundled JavaScript parses cleanly with zero syntax errors.
  new vm.Script(output, { filename: 'dist/content.js' });
  return output;
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const bundle = buildBundleString();

  if (checkOnly) {
    if (!fs.existsSync(OUT_FILE)) {
      console.error('dist/content.js does not exist. Run `npm run build`.');
      process.exit(1);
    }
    const existing = fs.readFileSync(OUT_FILE, 'utf8');
    if (existing !== bundle) {
      console.error('dist/content.js is out of sync with src/. Run `npm run build`.');
      process.exit(1);
    }
    console.log('dist/content.js is up to date and matches deterministic build output.');
    return;
  }

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, bundle, 'utf8');
  console.log(`Built ${path.relative(ROOT_DIR, OUT_FILE)} (${Buffer.byteLength(bundle, 'utf8')} bytes)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
