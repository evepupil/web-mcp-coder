import { z } from 'zod';
import {
  CURRENT_CONFIG_SCHEMA_VERSION,
  DEFAULT_INTERNAL_PORT,
  DEFAULT_LOG_MAX_ROWS,
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_PUBLIC_PORT,
} from '../constants/index.js';
import { DEFAULT_PUBLIC_AUTH_CONFIG, PublicAuthConfigSchema } from './auth.js';
import { ProjectConfigSchema } from './project.js';
import { DEFAULT_TUNNEL_CONFIG, TunnelConfigSchema } from './tunnel.js';

export const LoggingConfigSchema = z.object({
  retentionDays: z.number().int().min(1).max(3650).default(DEFAULT_LOG_RETENTION_DAYS),
  maxRows: z.number().int().min(100).max(5_000_000).default(DEFAULT_LOG_MAX_ROWS),
});

export const PluginStateEntrySchema = z.object({
  enabled: z.boolean().default(true),
  settings: z.record(z.string(), z.unknown()).default({}),
});

export const AppConfigSchema = z.object({
  schemaVersion: z.number().int().min(1).default(CURRENT_CONFIG_SCHEMA_VERSION),
  internalPort: z.number().int().min(1).max(65535).default(DEFAULT_INTERNAL_PORT),
  publicPort: z.number().int().min(1).max(65535).default(DEFAULT_PUBLIC_PORT),
  projects: z.array(ProjectConfigSchema).default([]),
  tunnel: TunnelConfigSchema.default(() => ({ ...DEFAULT_TUNNEL_CONFIG })),
  publicAuth: PublicAuthConfigSchema.default(() => ({ ...DEFAULT_PUBLIC_AUTH_CONFIG })),
  logging: LoggingConfigSchema.default(() => ({
    retentionDays: DEFAULT_LOG_RETENTION_DAYS,
    maxRows: DEFAULT_LOG_MAX_ROWS,
  })),
  plugins: z.record(z.string(), PluginStateEntrySchema).default({}),
  skillRoots: z.array(z.string().min(1)).default([]),
});

export function createDefaultAppConfig(): z.infer<typeof AppConfigSchema> {
  return AppConfigSchema.parse({});
}
