import { z } from 'zod';

export const TunnelModeSchema = z.enum(['quick', 'named']);

export const TunnelStateSchema = z.enum([
  'stopped',
  'starting',
  'running',
  'reconnecting',
  'error',
]);

export const TunnelConfigSchema = z.object({
  mode: TunnelModeSchema.default('quick'),
  namedToken: z.string().default(''),
  publicHostname: z.string().default(''),
  autoStart: z.boolean().default(false),
});

export const DEFAULT_TUNNEL_CONFIG: Readonly<z.infer<typeof TunnelConfigSchema>> = {
  mode: 'quick',
  namedToken: '',
  publicHostname: '',
  autoStart: false,
};

export const TunnelRuntimeStatusSchema = z.object({
  state: TunnelStateSchema,
  mode: TunnelModeSchema,
  publicUrl: z.string().nullable(),
  startedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  cloudflaredPath: z.string().nullable(),
  cloudflaredVersion: z.string().nullable(),
});
