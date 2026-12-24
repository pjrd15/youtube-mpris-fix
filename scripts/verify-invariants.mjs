import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function verifyManifest() {
  const manifestPath = path.join(ROOT_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
  assert.equal(manifest.background, undefined, 'background/service worker is forbidden');
  assert.equal(manifest.permissions, undefined, 'extra permissions are forbidden');
  assert.equal(manifest.host_permissions, undefined, 'extra host_permissions are forbidden');
  assert.equal(manifest.optional_permissions, undefined, 'optional_permissions are forbidden');
  assert.equal(manifest.action, undefined, 'popup/action UI is forbidden');
  assert.equal(manifest.options_ui, undefined, 'options UI is forbidden');

  assert.equal(Array.isArray(manifest.content_scripts), true, 'content_scripts must be an array');
  assert.equal(manifest.content_scripts.length, 1, 'exactly one content_script entry expected');

  const cs = manifest.content_scripts[0];
  assert.deepEqual(cs.matches, [
    '*://www.youtube.com/*',
    '*://m.youtube.com/*',
    '*://music.youtube.com/*',
  ]);
  assert.deepEqual(cs.exclude_matches, [
    '*://www.youtube.com/embed/*',
    '*://m.youtube.com/embed/*',
  ]);
  assert.equal(cs.world, 'MAIN', 'content script must run in MAIN world');
  assert.notEqual(cs.all_frames, true, 'must not inject into third-party embed frames');

  for (const scriptRel of cs.js) {
    assert.equal(
      fs.existsSync(path.join(ROOT_DIR, scriptRel)),
      true,
      `content script file missing: ${scriptRel}`
    );
  }

  for (const iconRel of Object.values(manifest.icons || {})) {
    assert.equal(
      fs.existsSync(path.join(ROOT_DIR, iconRel)),
      true,
      `icon file missing: ${iconRel}`
    );
  }

  const gecko = manifest.browser_specific_settings?.gecko;
  const geckoAndroid = manifest.browser_specific_settings?.gecko_android;
  assert.ok(gecko?.id, 'gecko.id must be defined');
  assert.match(
    gecko.id,
    /^(?:[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\})$/,
    'gecko.id must be a valid email-style add-on ID or GUID'
  );
  assert.equal(gecko.update_url, undefined, 'Listed AMO add-ons must not declare update_url');
  assert.ok(
    typeof manifest.homepage_url === 'string' && manifest.homepage_url.startsWith('https://github.com/'),
    'homepage_url must point to the HTTPS GitHub repository'
  );
  assert.ok(
    Number.parseFloat(gecko?.strict_min_version) >= 140,
    'gecko.strict_min_version must be >= 140.0 for data_collection_permissions'
  );
  assert.ok(
    Number.parseFloat(geckoAndroid?.strict_min_version) >= 142,
    'gecko_android.strict_min_version must be >= 142.0 for data_collection_permissions'
  );
  assert.deepEqual(
    gecko?.data_collection_permissions,
    { required: ['none'] },
    'data_collection_permissions.required must be ["none"]'
  );
}

function verifySourceInvariants() {
  const srcFiles = fs
    .readdirSync(path.join(ROOT_DIR, 'src'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join(ROOT_DIR, 'src', f));

  const targets = [...srcFiles, path.join(ROOT_DIR, 'dist', 'content.js')];

  const forbiddenPatterns = [
    {
      name: 'micro-seeking self-assignment',
      regex: /\bcurrentTime\s*=\s*[\w$.[\]]+\.currentTime\b/,
    },
    {
      name: 'micro-seeking += 0',
      regex: /\bcurrentTime\s*\+=\s*0\b/,
    },
    {
      name: 'busy polling via setInterval',
      regex: /\bsetInterval\s*\(/,
    },
    {
      name: 'network fetch call',
      regex: /\bfetch\s*\(/,
    },
    {
      name: 'XMLHttpRequest usage',
      regex: /\bXMLHttpRequest\b/,
    },
    {
      name: 'WebSocket usage',
      regex: /\bWebSocket\b/,
    },
    {
      name: 'sendBeacon telemetry usage',
      regex: /\bsendBeacon\s*\(/,
    },
    {
      name: 'eval usage',
      regex: /\beval\s*\(/,
    },
    {
      name: 'new Function usage',
      regex: /\bnew\s+Function\s*\(/,
    },
    {
      name: 'document-wide video querySelectorAll scan',
      regex: /querySelectorAll\s*\(\s*['"][^'"]*video/,
    },
    {
      name: 'MutationObserver attached to documentElement',
      regex: /\.observe\s*\(\s*[\w$.]*documentElement\b/,
    },
  ];

  for (const filePath of targets) {
    assert.equal(fs.existsSync(filePath), true, `Expected file to exist: ${filePath}`);
    const content = fs.readFileSync(filePath, 'utf8');
    // Strip block and line comments so prose comments documenting forbidden patterns do not false-positive.
    const codeOnly = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:\\])\/\/.*$/gm, '$1');

    for (const rule of forbiddenPatterns) {
      assert.equal(
        rule.regex.test(codeOnly),
        false,
        `Invariant violation (${rule.name}) found in ${path.relative(ROOT_DIR, filePath)}`
      );
    }
  }
}

verifyManifest();
verifySourceInvariants();
console.log('All manifest and static engineering invariants verified.');
