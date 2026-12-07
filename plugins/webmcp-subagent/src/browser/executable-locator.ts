import { constants as fsConstants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';

export type BrowserChannel = 'chrome' | 'msedge' | 'chromium';

export interface DetectedBrowser {
  readonly path: string;
  readonly channel: BrowserChannel;
  readonly name: string;
}

interface BrowserCandidate {
  readonly path: string;
  readonly channel: BrowserChannel;
  readonly name: string;
}

interface LinuxBinarySpec {
  readonly bin: string;
  readonly channel: BrowserChannel;
  readonly name: string;
}

function inferChannelFromPath(filePath: string): BrowserChannel {
  const lowerName = basename(filePath).toLowerCase();
  if (lowerName.includes('edge') || lowerName.includes('msedge')) {
    return 'msedge';
  }
  if (lowerName.includes('chromium')) {
    return 'chromium';
  }
  return 'chrome';
}

function formatCustomBrowserName(channel: BrowserChannel): string {
  switch (channel) {
    case 'msedge':
      return 'Microsoft Edge (自定义)';
    case 'chromium':
      return 'Chromium (自定义)';
    case 'chrome':
      return 'Google Chrome (自定义)';
  }
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return false;
    }
    if (process.platform !== 'win32') {
      await access(filePath, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function buildWindowsCandidates(): BrowserCandidate[] {
  const programFiles = process.env.PROGRAMFILES ?? 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');

  return [
    {
      path: join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      channel: 'chrome',
      name: 'Google Chrome',
    },
    {
      path: join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      channel: 'chrome',
      name: 'Google Chrome',
    },
    {
      path: join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      channel: 'chrome',
      name: 'Google Chrome',
    },
    {
      path: join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      channel: 'msedge',
      name: 'Microsoft Edge',
    },
    {
      path: join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      channel: 'msedge',
      name: 'Microsoft Edge',
    },
    {
      path: join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      channel: 'msedge',
      name: 'Microsoft Edge',
    },
  ];
}

function buildMacCandidates(): BrowserCandidate[] {
  const userApps = join(homedir(), 'Applications');
  return [
    {
      path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      channel: 'chrome',
      name: 'Google Chrome',
    },
    {
      path: join(userApps, 'Google Chrome.app/Contents/MacOS/Google Chrome'),
      channel: 'chrome',
      name: 'Google Chrome',
    },
    {
      path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      channel: 'msedge',
      name: 'Microsoft Edge',
    },
    {
      path: join(userApps, 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
      channel: 'msedge',
      name: 'Microsoft Edge',
    },
    {
      path: '/Applications/Chromium.app/Contents/MacOS/Chromium',
      channel: 'chromium',
      name: 'Chromium',
    },
  ];
}

function buildLinuxCandidates(): BrowserCandidate[] {
  const candidates: BrowserCandidate[] = [
    { path: '/usr/bin/google-chrome', channel: 'chrome', name: 'Google Chrome' },
    { path: '/usr/bin/google-chrome-stable', channel: 'chrome', name: 'Google Chrome' },
    { path: '/usr/local/bin/google-chrome', channel: 'chrome', name: 'Google Chrome' },
    { path: '/usr/bin/microsoft-edge', channel: 'msedge', name: 'Microsoft Edge' },
    { path: '/usr/bin/microsoft-edge-stable', channel: 'msedge', name: 'Microsoft Edge' },
    { path: '/usr/bin/chromium', channel: 'chromium', name: 'Chromium' },
    { path: '/usr/bin/chromium-browser', channel: 'chromium', name: 'Chromium' },
    { path: '/snap/bin/chromium', channel: 'chromium', name: 'Chromium' },
  ];

  const pathEnv = process.env.PATH ?? '';
  const pathDirs = pathEnv.split(delimiter).filter((dir) => dir.length > 0);
  const binarySpecs: readonly LinuxBinarySpec[] = [
    { bin: 'google-chrome', channel: 'chrome', name: 'Google Chrome' },
    { bin: 'google-chrome-stable', channel: 'chrome', name: 'Google Chrome' },
    { bin: 'microsoft-edge', channel: 'msedge', name: 'Microsoft Edge' },
    { bin: 'microsoft-edge-stable', channel: 'msedge', name: 'Microsoft Edge' },
    { bin: 'chromium', channel: 'chromium', name: 'Chromium' },
    { bin: 'chromium-browser', channel: 'chromium', name: 'Chromium' },
  ];

  for (const spec of binarySpecs) {
    for (const dir of pathDirs) {
      candidates.push({
        path: join(dir, spec.bin),
        channel: spec.channel,
        name: spec.name,
      });
    }
  }

  return candidates;
}

function getPlatformCandidates(): BrowserCandidate[] {
  if (process.platform === 'win32') {
    return buildWindowsCandidates();
  }
  if (process.platform === 'darwin') {
    return buildMacCandidates();
  }
  return buildLinuxCandidates();
}

/**
 * 探测本机真实浏览器可执行文件：优先检查显式覆盖路径，随后按当前操作系统标准安装目录依次探测 Chrome / Edge / Chromium。
 */
export async function locateRealBrowser(overridePath?: string): Promise<DetectedBrowser | null> {
  const trimmedOverride = overridePath?.trim() ?? '';
  if (trimmedOverride.length > 0 && (await isExecutableFile(trimmedOverride))) {
    const channel = inferChannelFromPath(trimmedOverride);
    return {
      path: trimmedOverride,
      channel,
      name: formatCustomBrowserName(channel),
    };
  }

  const seenPaths = new Set<string>();
  for (const candidate of getPlatformCandidates()) {
    const dedupeKey = process.platform === 'win32' ? candidate.path.toLowerCase() : candidate.path;
    if (seenPaths.has(dedupeKey)) {
      continue;
    }
    seenPaths.add(dedupeKey);

    if (await isExecutableFile(candidate.path)) {
      return {
        path: candidate.path,
        channel: candidate.channel,
        name: candidate.name,
      };
    }
  }

  return null;
}
