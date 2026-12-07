import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const desktopRequire = createRequire(join(rootDir, 'packages', 'desktop', 'package.json'));
const { build } = desktopRequire('esbuild');
const daemonEntry = join(rootDir, 'packages', 'daemon', 'dist', 'bin.js');
const outputDir = join(rootDir, 'packages', 'desktop', 'src-tauri', 'resources', 'daemon');

if (!existsSync(daemonEntry)) {
  throw new Error(`未找到 daemon 构建产物: ${daemonEntry}，请先执行 pnpm build`);
}

mkdirSync(outputDir, { recursive: true });

for (const entry of readdirSync(outputDir)) {
  if (entry === '.gitkeep') {
    continue;
  }
  rmSync(join(outputDir, entry), { recursive: true, force: true });
}

await build({
  entryPoints: [daemonEntry],
  outfile: join(outputDir, 'bin.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['playwright-core'],
  banner: {
    js: "import { createRequire as __wmcCreateRequire } from 'node:module'; const require = __wmcCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
});

writeFileSync(
  join(outputDir, 'package.json'),
  `${JSON.stringify(
    {
      name: '@wmc/daemon-runtime',
      version: '0.1.0',
      private: true,
      type: 'module',
    },
    null,
    2,
  )}\n`,
  'utf8',
);

const subagentPkg = join(rootDir, 'plugins', 'webmcp-subagent', 'package.json');
const subagentRequire = createRequire(subagentPkg);
const playwrightPkgDir = dirname(subagentRequire.resolve('playwright-core/package.json'));
const targetPlaywrightDir = join(outputDir, 'node_modules', 'playwright-core');

mkdirSync(dirname(targetPlaywrightDir), { recursive: true });
cpSync(playwrightPkgDir, targetPlaywrightDir, {
  recursive: true,
  filter: (sourcePath) => {
    const normalized = sourcePath.replaceAll('\\', '/');
    return !normalized.endsWith('/types') && !normalized.includes('/types/');
  },
});

process.stdout.write(`Staged desktop daemon bundle into ${outputDir}\n`);
