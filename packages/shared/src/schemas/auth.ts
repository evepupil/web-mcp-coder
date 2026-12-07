import { z } from 'zod';

export const PublicAuthConfigSchema = z.object({
  urlSecret: z.string().default(''),
  bearerToken: z.string().default(''),
  oauthEnabled: z.boolean().default(true),
  oauthPasscode: z.string().default(''),
  requireAuth: z.boolean().default(true),
});

export const DEFAULT_PUBLIC_AUTH_CONFIG: Readonly<z.infer<typeof PublicAuthConfigSchema>> = {
  urlSecret: '',
  bearerToken: '',
  oauthEnabled: true,
  oauthPasscode: '',
  requireAuth: true,
};
