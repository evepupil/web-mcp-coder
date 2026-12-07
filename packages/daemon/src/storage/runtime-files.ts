import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type DaemonRuntimeInfo, DaemonRuntimeInfoSchema } from '@wmc/shared';

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

async function applyOwnerOnlyPermission(filePath: string): Promise<void> {
  if (process.platform === 'win32') {
    return;
  }
  await chmod(filePath, 0o600);
}

export async function readOrCreateDaemonToken(tokenFile: string): Promise<string> {
  try {
    const existing = (await readFile(tokenFile, 'utf8')).trim();
    if (existing.length > 0) {
      await applyOwnerOnlyPermission(tokenFile);
      return existing;
    }
  } catch (error: unknown) {
    if (!isNodeErrorWithCode(error, 'ENOENT')) {
      throw error;
    }
  }

  await mkdir(dirname(tokenFile), { recursive: true });
  const generated = randomBytes(32).toString('hex');

  try {
    await writeFile(tokenFile, `${generated}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    await applyOwnerOnlyPermission(tokenFile);
    return generated;
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, 'EEXIST')) {
      const concurrent = (await readFile(tokenFile, 'utf8')).trim();
      if (concurrent.length > 0) {
        await applyOwnerOnlyPermission(tokenFile);
        return concurrent;
      }
      await writeFile(tokenFile, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
      await applyOwnerOnlyPermission(tokenFile);
      return generated;
    }
    throw error;
  }
}

export async function writeDaemonInfo(infoFile: string, info: DaemonRuntimeInfo): Promise<void> {
  const validated = DaemonRuntimeInfoSchema.parse(info);
  const dir = dirname(infoFile);
  await mkdir(dir, { recursive: true });

  const tempFile = join(dir, `.daemon-info.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tempFile, `${JSON.stringify(validated, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(tempFile, infoFile);
    await applyOwnerOnlyPermission(infoFile);
  } catch (error: unknown) {
    await rm(tempFile, { force: true });
    throw error;
  }
}

export async function readDaemonInfo(infoFile: string): Promise<DaemonRuntimeInfo | null> {
  let raw: string;
  try {
    raw = await readFile(infoFile, 'utf8');
  } catch (error: unknown) {
    if (isNodeErrorWithCode(error, 'ENOENT')) {
      return null;
    }
    throw error;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }

  const parsed = DaemonRuntimeInfoSchema.safeParse(parsedJson);
  return parsed.success ? parsed.data : null;
}

export async function removeDaemonInfo(infoFile: string): Promise<void> {
  await rm(infoFile, { force: true });
}
