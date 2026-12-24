#!/usr/bin/env node
// MC WebView hygiene verification (zero dependencies, Windows + Linux).
// Usage: node scripts/verify-hygiene.mjs [--all-files] [path ...]

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const webRoot = path.join(repoRoot, 'src', 'main', 'resources', 'assets', 'mcwebview', 'web');
const selfRelPath = path.posix.join('scripts', 'verify-hygiene.mjs');

const failures = [];
let jsCount = 0;
let cssCount = 0;
let trackedScanned = 0;

function walk(dir, extension, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, extension, results);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(extension)) {
      results.push(full);
    }
  }
  return results;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

// Check 1: JavaScript syntax via `node --check`.
for (const file of walk(webRoot, '.js')) {
  jsCount += 1;
  try {
    execFileSync(process.execPath, ['--check', file], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
  } catch (error) {
    const detail = (error.stderr || error.stdout || error.message || String(error)).trim();
    failures.push(`JS syntax check failed: ${toPosix(path.relative(repoRoot, file))}\n    ${detail.replace(/\r?\n/g, '\n    ')}`);
  }
}

// Check 2: CSS hygiene (no `transition: all` and no `outline: none`).
const cssForbidden = [/transition:\s*all/i, /outline:\s*none/i];
for (const file of walk(webRoot, '.css')) {
  cssCount += 1;
  const rel = toPosix(path.relative(repoRoot, file));
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const pattern of cssForbidden) {
      if (pattern.test(line)) {
        failures.push(`CSS hygiene violation (${pattern.source}): ${rel}:${index + 1}: ${line.trim()}`);
      }
    }
  });
}

// Check 3: tracked-file name and secret scan.
const args = process.argv.slice(2);
const positionalPaths = args.filter((arg) => !arg.startsWith('-'));
const lsArgs = ['-c', 'core.quotepath=false', 'ls-files', '-z'];
if (positionalPaths.length > 0) {
  lsArgs.push('--', ...positionalPaths);
}

let trackedFiles = [];
const lsResult = spawnSync('git', lsArgs, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (lsResult.error || lsResult.status !== 0) {
  const detail = lsResult.error ? lsResult.error.message : (lsResult.stderr || '').trim();
  failures.push(`Unable to list tracked files via git ls-files: ${detail}`);
} else {
  trackedFiles = lsResult.stdout.split('\0').filter(Boolean);
}

const forbiddenName = /^(AGENTS|AGENT-LOG|ROADMAP.*|HANDOFF.*)\.md$/;
const binaryExtensions = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tif', '.tiff',
  '.jar', '.zip', '.gz', '.tar', '.7z', '.rar', '.class', '.exe', '.dll',
  '.so', '.dylib', '.bin', '.pdf', '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.ogg', '.wav', '.webm', '.mov', '.avi', '.jfr', '.hprof',
]);
const secretPatterns = [
  {
    label: 'Discord webhook URL',
    // Requires at least one token character after `/webhooks/` so bare
    // prefix literals and documentation placeholders like `/webhooks/...`
    // do not trigger, while dummy or real webhook URLs do.
    regex: /https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"']*[A-Za-z0-9_-][^\s"']*/g,
  },
  {
    label: 'private key block',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  },
  {
    label: 'GitHub personal access token',
    regex: /\bghp_[A-Za-z0-9]{20,}\b/g,
  },
  {
    label: 'Google API key',
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  },
  {
    label: 'OpenAI-style secret key',
    regex: /\bsk-[A-Za-z0-9]{20,}\b/g,
  },
];

for (const relPath of trackedFiles) {
  const posixRel = toPosix(relPath);
  const baseName = path.posix.basename(posixRel);
  if (forbiddenName.test(baseName)) {
    failures.push(`Forbidden local-only note is tracked: ${posixRel}`);
  }
  if (posixRel === selfRelPath) continue;
  if (binaryExtensions.has(path.posix.extname(baseName).toLowerCase())) continue;

  const fullPath = path.join(repoRoot, ...posixRel.split('/'));
  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    continue; // Deleted from the working tree but still tracked.
  }
  if (!stat.isFile()) continue;

  const content = fs.readFileSync(fullPath, 'utf8');
  trackedScanned += 1;

  for (const { label, regex } of secretPatterns) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(content)) !== null) {
      const lineNumber = content.slice(0, match.index).split('\n').length;
      const snippet = match[0].length > 120 ? `${match[0].slice(0, 117)}...` : match[0];
      failures.push(`Secret pattern (${label}): ${posixRel}:${lineNumber}: ${snippet}`);
      if (match[0].length === 0) regex.lastIndex += 1;
    }
  }
}

if (failures.length > 0) {
  console.error(`Hygiene checks FAILED (${failures.length} issue${failures.length === 1 ? '' : 's'}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `Hygiene checks passed: ${jsCount} JS files, ${cssCount} CSS files, ${trackedScanned} tracked files scanned`,
);
