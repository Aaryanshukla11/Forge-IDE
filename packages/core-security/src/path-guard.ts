import fs from 'node:fs';
import path from 'node:path';

const WINDOWS_DEVICE_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

const PROTECTED_EXACT_FILES = new Set([
  'package.json',
  '.npmrc',
  '.pnpmfile.cjs',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'turbo.json',
  'makefile',
  'cmakelists.txt',
  'pyproject.toml',
  'cargo.toml',
  'cargo.lock',
  'poetry.lock',
  'pom.xml',
  'build.gradle',
  'go.mod',
]);

export interface PathAuthorizationResult {
  authorized: boolean;
  resolvedPath: string;
  relativePath: string;
  isSensitive: boolean;
  isProtectedManifest: boolean;
  reason?: string;
}

export function isSensitivePath(relativePath: string): boolean {
  const lower = relativePath.toLowerCase();
  const base = path.basename(lower);

  if (base === '.env' || base.startsWith('.env.')) return true;
  if (base.endsWith('.pem') || base.endsWith('.key')) return true;
  if (base.startsWith('id_rsa') || base.startsWith('id_ed25519')) return true;
  if (lower === '.git/config' || lower.endsWith('/.git/config')) return true;

  return false;
}

export function isProtectedManifestPath(relativePath: string): boolean {
  const lower = relativePath.toLowerCase();
  const base = path.basename(lower);

  // Exact manifest check
  if (PROTECTED_EXACT_FILES.has(base)) return true;

  // Tooling/test/bundler configs: tsconfig*.json, *.config.{js,ts,mjs,cjs,mts,cts}
  if (base.startsWith('tsconfig') && base.endsWith('.json')) return true;
  if (base.includes('.config.') && /\.(js|ts|mjs|cjs|mts|cts)$/.test(base)) {
    return true;
  }

  // Workflows and hooks: .github/workflows/**, .git/hooks/**, .husky/**, .forge/**
  if (
    lower.startsWith('.github/workflows/') ||
    lower.startsWith('.git/hooks/') ||
    lower.startsWith('.husky/') ||
    lower.startsWith('.forge/')
  ) {
    return true;
  }

  // Executable scripts
  if (/\.(ps1|psm1|psd1|bat|cmd|sh)$/.test(base)) return true;

  return false;
}

export function resolveAndAuthorize(
  workspaceRoot: string,
  targetPath: string,
): PathAuthorizationResult {
  // 1. Reject null bytes
  if (targetPath.includes('\0') || workspaceRoot.includes('\0')) {
    return {
      authorized: false,
      resolvedPath: '',
      relativePath: '',
      isSensitive: false,
      isProtectedManifest: false,
      reason: 'Path contains null bytes',
    };
  }

  // 2. Reject UNC paths (unless explicitly permitted as workspace root)
  if (targetPath.startsWith('\\\\') || targetPath.startsWith('//')) {
    return {
      authorized: false,
      resolvedPath: '',
      relativePath: '',
      isSensitive: false,
      isProtectedManifest: false,
      reason: 'UNC network paths are prohibited',
    };
  }

  // 3. Resolve real workspace root
  const resolvedRoot = path.resolve(workspaceRoot);
  let realRoot = resolvedRoot;
  try {
    if (fs.existsSync(resolvedRoot)) {
      realRoot = fs.realpathSync.native(resolvedRoot);
    }
  } catch {
    // fallback
  }

  // 4. Resolve target path
  const resolvedTarget = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(realRoot, targetPath);

  // Resolve deepest existing ancestor to guard against symlink traversal
  let currentCheck = resolvedTarget;
  const trailingParts: string[] = [];

  while (currentCheck && !fs.existsSync(currentCheck)) {
    trailingParts.unshift(path.basename(currentCheck));
    const parent = path.dirname(currentCheck);
    if (parent === currentCheck) break;
    currentCheck = parent;
  }

  let realTarget = resolvedTarget;
  if (fs.existsSync(currentCheck)) {
    try {
      const realAncestor = fs.realpathSync.native(currentCheck);
      realTarget =
        trailingParts.length > 0 ? path.join(realAncestor, ...trailingParts) : realAncestor;
    } catch {
      // fallback
    }
  }

  // 5. Check Windows device names in path segments
  const parts = realTarget.split(/[\\/]/);
  for (const part of parts) {
    const base = part.split('.')[0]?.toUpperCase() ?? '';
    if (WINDOWS_DEVICE_NAMES.has(base)) {
      return {
        authorized: false,
        resolvedPath: realTarget,
        relativePath: '',
        isSensitive: false,
        isProtectedManifest: false,
        reason: `Windows reserved device name: ${part}`,
      };
    }
  }

  // 6. Platform-aware containment check
  const rootNorm = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const targetNorm = process.platform === 'win32' ? realTarget.toLowerCase() : realTarget;

  const rootPrefix = rootNorm.endsWith(path.sep) ? rootNorm : rootNorm + path.sep;
  const isContained = targetNorm === rootNorm || targetNorm.startsWith(rootPrefix);

  if (!isContained) {
    return {
      authorized: false,
      resolvedPath: realTarget,
      relativePath: '',
      isSensitive: false,
      isProtectedManifest: false,
      reason: 'Path escapes workspace root',
    };
  }

  const relPath = path.relative(realRoot, realTarget).replace(/\\/g, '/');

  // 7. Check sensitive dotfiles and protected manifests
  const sensitive = isSensitivePath(relPath);
  const protectedManifest = isProtectedManifestPath(relPath);

  return {
    authorized: true,
    resolvedPath: realTarget,
    relativePath: relPath,
    isSensitive: sensitive,
    isProtectedManifest: protectedManifest,
  };
}

export const PathGuard = {
  resolveAndAuthorize,
  isSensitivePath,
  isProtectedManifestPath,
};
