import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type AppConfig, AppConfigSchema, WmcError } from '@wmc/shared';

export type ConfigChangeListener = (config: AppConfig) => void;
export type ConfigMutator = ((draft: AppConfig) => AppConfig) | ((draft: AppConfig) => void);

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function generateOAuthPasscode(): string {
  // 16 位 URL 安全随机口令，避免人工输入时出现难辨符号
  return randomBytes(12).toString('base64url').slice(0, 16);
}

export function createDefaultAppConfig(): AppConfig {
  return AppConfigSchema.parse({
    publicAuth: {
      urlSecret: randomBytes(32).toString('hex'),
      bearerToken: randomBytes(32).toString('hex'),
      oauthEnabled: true,
      oauthPasscode: generateOAuthPasscode(),
      requireAuth: true,
    },
  });
}

export class ConfigStore {
  private readonly configFile: string;
  private currentConfig: AppConfig | null = null;
  private readonly listeners = new Set<ConfigChangeListener>();
  private writeQueue: Promise<void> = Promise.resolve();

  public constructor(configFile: string) {
    this.configFile = configFile;
  }

  public async load(): Promise<AppConfig> {
    let raw: string;
    try {
      raw = await readFile(this.configFile, 'utf8');
    } catch (error: unknown) {
      if (isNodeErrorWithCode(error, 'ENOENT')) {
        const defaultConfig = createDefaultAppConfig();
        await this.writeAtomic(defaultConfig);
        this.currentConfig = defaultConfig;
        return structuredClone(defaultConfig);
      }
      throw new WmcError('INTERNAL_ERROR', `读取配置文件失败: ${this.configFile}`, {
        cause: error,
      });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch (error: unknown) {
      const backupFile = await this.backupCorruptFile();
      throw new WmcError('INTERNAL_ERROR', `配置文件 JSON 解析失败，已备份至 ${backupFile}`, {
        cause: error,
        details: { configFile: this.configFile, backupFile },
      });
    }

    const validated = AppConfigSchema.safeParse(parsedJson);
    if (!validated.success) {
      const backupFile = await this.backupCorruptFile();
      throw new WmcError('INTERNAL_ERROR', `配置文件结构校验失败，已备份至 ${backupFile}`, {
        details: {
          configFile: this.configFile,
          backupFile,
          issues: validated.error.issues,
        },
      });
    }

    this.currentConfig = validated.data;
    return structuredClone(validated.data);
  }

  public get(): AppConfig {
    if (this.currentConfig === null) {
      throw new WmcError('INTERNAL_ERROR', '配置尚未加载，请先调用 ConfigStore.load()');
    }
    return structuredClone(this.currentConfig);
  }

  public update(mutator: ConfigMutator): Promise<AppConfig> {
    const task = this.writeQueue.then(async () => {
      if (this.currentConfig === null) {
        await this.load();
      }
      const base = this.currentConfig;
      if (base === null) {
        throw new WmcError('INTERNAL_ERROR', '配置初始化失败');
      }

      const draft = structuredClone(base);
      const mutated = mutator(draft);
      const candidate: unknown = mutated ?? draft;
      const validated = AppConfigSchema.safeParse(candidate);
      if (!validated.success) {
        throw new WmcError('INVALID_ARGUMENT', `配置更新校验失败: ${validated.error.message}`, {
          details: { issues: validated.error.issues },
        });
      }

      await this.writeAtomic(validated.data);
      this.currentConfig = validated.data;
      const snapshot = structuredClone(validated.data);
      this.notifyListeners(snapshot);
      return snapshot;
    });

    // 某次更新失败后保持队列可继续执行，避免阻塞后续写入
    this.writeQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  public onChange(listener: ConfigChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async backupCorruptFile(): Promise<string> {
    const backupFile = `${this.configFile}.corrupt.${Date.now()}`;
    await copyFile(this.configFile, backupFile);
    return backupFile;
  }

  private async writeAtomic(config: AppConfig): Promise<void> {
    const dir = dirname(this.configFile);
    await mkdir(dir, { recursive: true });
    const tempFile = join(dir, `.config.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      await writeFile(tempFile, `${JSON.stringify(config, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      await rename(tempFile, this.configFile);
    } catch (error: unknown) {
      await rm(tempFile, { force: true });
      throw error;
    }
  }

  private notifyListeners(config: AppConfig): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(structuredClone(config));
      } catch {
        // 隔离单个订阅者的异常，保证其余订阅者正常收到配置变更
      }
    }
  }
}
