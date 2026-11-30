import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const daemonRoot = path.resolve(__dirname, '..');
const srcFile = path.join(__dirname, 'win32_named_pipe.cpp');
const outDir = path.join(daemonRoot, 'dist', 'native');
const outFile = path.join(outDir, 'forge_win32_pipe.node');

if (process.platform !== 'win32') {
  console.log('Skipping Win32 native named pipe addon build on non-Windows platform.');
  process.exit(0);
}

function findNodeGypAssets() {
  if (process.env.FORGE_NODE_HEADERS_DIR && process.env.FORGE_NODE_LIB_PATH) {
    return {
      includeDir: process.env.FORGE_NODE_HEADERS_DIR,
      libPath: process.env.FORGE_NODE_LIB_PATH,
    };
  }

  const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  const cacheBase = path.join(localAppData, 'node-gyp', 'Cache');
  const currentVer = process.version.startsWith('v') ? process.version.slice(1) : process.version;
  const candidateDirs = [currentVer];

  if (fs.existsSync(cacheBase)) {
    for (const entry of fs.readdirSync(cacheBase)) {
      if (!candidateDirs.includes(entry)) {
        candidateDirs.push(entry);
      }
    }
  }

  for (const ver of candidateDirs) {
    const includeDir = path.join(cacheBase, ver, 'include', 'node');
    const libPath = path.join(cacheBase, ver, 'x64', 'node.lib');
    if (fs.existsSync(path.join(includeDir, 'node_api.h')) && fs.existsSync(libPath)) {
      return { includeDir, libPath };
    }
  }

  throw new Error(
    `Could not locate node-gyp headers (node_api.h) and x64 node.lib under ${cacheBase}. ` +
      'Ensure Node.js development headers or FORGE_NODE_HEADERS_DIR / FORGE_NODE_LIB_PATH are configured.',
  );
}

function findVcvars64() {
  const candidates = [
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\Professional\\VC\\Auxiliary\\Build\\vcvars64.bat',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\Enterprise\\VC\\Auxiliary\\Build\\vcvars64.bat',
  ];

  const vswherePath = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe';
  if (fs.existsSync(vswherePath)) {
    try {
      const installPath = execFileSync(
        vswherePath,
        [
          '-latest',
          '-products',
          '*',
          '-requires',
          'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
          '-property',
          'installationPath',
        ],
        { encoding: 'utf8' },
      ).trim();
      if (installPath) {
        const discovered = path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
        candidates.unshift(discovered);
      }
    } catch {
      // ignore vswhere failure and continue fallback list
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    'Could not locate Visual Studio vcvars64.bat (C++ x64 Build Tools required for Win32 N-API addon).',
  );
}

function needsRebuild() {
  if (!fs.existsSync(outFile)) return true;
  const outMtime = fs.statSync(outFile).mtimeMs;
  const srcMtime = fs.statSync(srcFile).mtimeMs;
  const scriptMtime = fs.statSync(__filename).mtimeMs;
  return srcMtime > outMtime || scriptMtime > outMtime;
}

if (!needsRebuild()) {
  console.log(`Win32 N-API pipe addon up to date: ${outFile}`);
  process.exit(0);
}

const { includeDir, libPath } = findNodeGypAssets();
const vcvars64 = findVcvars64();
fs.mkdirSync(outDir, { recursive: true });
const tempObjDir = path.join(outDir, 'obj');
fs.mkdirSync(tempObjDir, { recursive: true });

const batchScriptPath = path.join(os.tmpdir(), `forge-win32-build-${String(process.pid)}.cmd`);
const batchContent = [
  '@echo off',
  `call "${vcvars64}"`,
  'if errorlevel 1 exit /b %errorlevel%',
  `cl.exe /nologo /O2 /EHsc /MD /LD /std:c++17 /W4 /DNOMINMAX /DWIN32_LEAN_AND_MEAN /DUNICODE /D_UNICODE /I"${includeDir}" /Fo"${tempObjDir}\\\\" "${srcFile}" /Fe:"${outFile}" /link /LIBPATH:"${path.dirname(libPath)}" node.lib advapi32.lib kernel32.lib`,
  'if errorlevel 1 exit /b %errorlevel%',
].join('\r\n');

console.log(`Compiling Win32 Named Pipe N-API addon -> ${outFile}`);
fs.writeFileSync(batchScriptPath, batchContent, 'utf8');
try {
  execFileSync('cmd.exe', ['/d', '/c', batchScriptPath], {
    stdio: 'inherit',
    cwd: __dirname,
  });
} finally {
  fs.rmSync(batchScriptPath, { force: true });
}

// Clean intermediate .obj/.exp/.lib files, leaving only forge_win32_pipe.node
fs.rmSync(tempObjDir, { recursive: true, force: true });
for (const ext of ['.exp', '.lib']) {
  const artifact = path.join(outDir, `forge_win32_pipe${ext}`);
  if (fs.existsSync(artifact)) {
    fs.rmSync(artifact, { force: true });
  }
}
