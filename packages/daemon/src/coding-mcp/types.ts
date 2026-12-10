import type { ToolSource } from '@wmc/shared';
import type { z } from 'zod';
import type { ToolAuditor } from '../logging/index.js';
import type { ProjectService } from '../projects/index.js';

export interface CodingToolContext {
  readonly projectService: ProjectService;
  readonly auditor: ToolAuditor;
  readonly source?: ToolSource | undefined;
  readonly skillRoots?: readonly string[] | undefined;
  readonly getSkillRoots?: (() => readonly string[]) | undefined;
  readonly homeDir?: string | undefined;
}

export interface CodingMcpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodRawShape;
  execute(args: Record<string, unknown>, ctx: CodingToolContext): Promise<unknown>;
}

export function resolveToolSource(ctx: CodingToolContext): ToolSource {
  return ctx.source ?? 'remote-coding-mcp';
}

export function resolveConfiguredSkillRoots(ctx: CodingToolContext): readonly string[] {
  if (ctx.getSkillRoots !== undefined) {
    return ctx.getSkillRoots();
  }
  return ctx.skillRoots ?? [];
}
