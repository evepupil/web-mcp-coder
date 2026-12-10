import type { ToolSource } from '@wmc/shared';
import type { z } from 'zod';
import type { BoardService } from '../board/index.js';
import type { ToolAuditor } from '../logging/index.js';
import type { ProjectService } from '../projects/index.js';

export interface CodingToolContext {
  readonly projectService: ProjectService;
  readonly auditor: ToolAuditor;
  readonly source?: ToolSource | undefined;
  readonly boardService?: BoardService | undefined;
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
