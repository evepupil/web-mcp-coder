import { z } from 'zod';

export const SkillTargetIdSchema = z.enum(['agents', 'codex', 'claude']);

export const SkillTargetInfoSchema = z.object({
  id: SkillTargetIdSchema,
  label: z.string().min(1),
  path: z.string().min(1),
  detected: z.boolean(),
  installed: z.boolean(),
  needsUpdate: z.boolean(),
});

export const SkillStatusResponseSchema = z.object({
  name: z.string().min(1),
  content: z.string().min(1),
  targets: z.array(SkillTargetInfoSchema),
});

export const InstallSkillInputSchema = z.object({
  targets: z.array(SkillTargetIdSchema).min(1).optional(),
});

export const InstallSkillResponseSchema = SkillStatusResponseSchema.extend({
  installedPaths: z.array(z.string().min(1)),
});
