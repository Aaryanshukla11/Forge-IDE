import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Authoritative acyclic dependency matrix from SYSTEM_ARCHITECTURE.md §2 & §3.
 */
const ALLOWED_WORKSPACE_DEPS = {
  '@forge/protocol': [],
  '@forge/core-persistence': ['@forge/protocol'],
  '@forge/core-security': ['@forge/protocol', '@forge/core-persistence'],
  '@forge/core-models': ['@forge/protocol', '@forge/core-persistence', '@forge/core-security'],
  '@forge/core-workspace': [
    '@forge/protocol',
    '@forge/core-persistence',
    '@forge/core-security',
    '@forge/core-models',
  ],
  '@forge/core-terminal': ['@forge/protocol', '@forge/core-persistence', '@forge/core-security'],
  '@forge/core-browser': ['@forge/protocol', '@forge/core-persistence', '@forge/core-security'],
  '@forge/core-tools': [
    '@forge/protocol',
    '@forge/core-persistence',
    '@forge/core-security',
    '@forge/core-workspace',
    '@forge/core-terminal',
    '@forge/core-browser',
  ],
  '@forge/core-agent': [
    '@forge/protocol',
    '@forge/core-persistence',
    '@forge/core-security',
    '@forge/core-models',
    '@forge/core-workspace',
    '@forge/core-tools',
  ],
  '@forge/extension-host': ['@forge/protocol', '@forge/core-persistence', '@forge/core-security'],
  '@forge/daemon': [
    '@forge/protocol',
    '@forge/core-persistence',
    '@forge/core-security',
    '@forge/core-models',
    '@forge/core-workspace',
    '@forge/core-terminal',
    '@forge/core-browser',
    '@forge/core-tools',
    '@forge/core-agent',
    '@forge/extension-host',
  ],
  '@forge/desktop': ['@forge/protocol'],
  '@forge/ui': ['@forge/protocol'],
};

function readManifests(baseDir) {
  const fullBase = path.join(ROOT, baseDir);
  if (!fs.existsSync(fullBase)) return [];
  const entries = fs.readdirSync(fullBase, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const pkgPath = path.join(fullBase, entry.name, 'package.json');
      if (!fs.existsSync(pkgPath)) {
        throw new Error(`Missing package.json in ${path.join(baseDir, entry.name)}`);
      }
      return {
        dir: path.join(baseDir, entry.name),
        manifest: JSON.parse(fs.readFileSync(pkgPath, 'utf8')),
      };
    });
}

const packages = [...readManifests('packages'), ...readManifests('apps')];
const graph = new Map();
const errors = [];

for (const { dir, manifest } of packages) {
  const pkgName = manifest.name;
  if (!(pkgName in ALLOWED_WORKSPACE_DEPS)) {
    errors.push(`Unexpected workspace package '${pkgName}' at '${dir}'`);
    continue;
  }

  const allDeps = {
    ...(manifest.dependencies ?? {}),
    ...(manifest.devDependencies ?? {}),
    ...(manifest.peerDependencies ?? {}),
  };

  const internalDeps = Object.keys(allDeps).filter((dep) => dep.startsWith('@forge/'));
  graph.set(pkgName, internalDeps);

  const allowedSet = new Set(ALLOWED_WORKSPACE_DEPS[pkgName]);
  for (const dep of internalDeps) {
    if (!allowedSet.has(dep)) {
      errors.push(`Forbidden architectural dependency: ${pkgName} -> ${dep}`);
    }
  }
}

for (const expectedPkg of Object.keys(ALLOWED_WORKSPACE_DEPS)) {
  if (!graph.has(expectedPkg)) {
    errors.push(`Missing required workspace package '${expectedPkg}'`);
  }
}

// DFS cycle detection across the workspace graph
const visitState = new Map(); // 0/undefined = unvisited, 1 = visiting, 2 = visited
function dfs(node, trail) {
  const state = visitState.get(node) ?? 0;
  if (state === 1) {
    errors.push(`Circular package dependency detected: ${[...trail, node].join(' -> ')}`);
    return;
  }
  if (state === 2) return;
  visitState.set(node, 1);
  for (const neighbor of graph.get(node) ?? []) {
    dfs(neighbor, [...trail, node]);
  }
  visitState.set(node, 2);
}

for (const pkgName of graph.keys()) {
  dfs(pkgName, []);
}

if (errors.length > 0) {
  console.error('Architecture boundary check failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `Architecture boundaries verified: ${packages.length} workspace packages, 0 violations, 0 cycles.`,
);
