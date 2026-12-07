import type { ProjectPermissions } from '@wmc/shared';
import type { z } from 'zod';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

export interface PublicProjectSummary {
  readonly alias: string;
  readonly description: string;
  readonly permissions: ProjectPermissions;
  readonly commandTimeoutMs: number;
}

export interface ListProjectsResult {
  readonly projects: readonly PublicProjectSummary[];
  readonly count: number;
}

const LIST_PROJECTS_SCHEMA: z.ZodRawShape = {};

export const listProjectsTool: CodingMcpToolDescriptor = {
  name: 'list_projects',
  description: '列出当前已启用的受管项目别名、简介与权限档位（不包含宿主机绝对路径）',
  inputSchema: LIST_PROJECTS_SCHEMA,
  async execute(rawArgs, ctx): Promise<ListProjectsResult> {
    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: null,
        toolName: 'list_projects',
        targetSummary: 'enabled projects',
        args: rawArgs,
      },
      async () => {
        const enabledProjects = ctx.projectService.list(true);
        const projects: PublicProjectSummary[] = enabledProjects.map((project) => ({
          alias: project.alias,
          description: project.description,
          permissions: project.permissions,
          commandTimeoutMs: project.commandTimeoutMs,
        }));

        return {
          value: { projects, count: projects.length },
          resultSummary: `返回 ${projects.length} 个已启用项目`,
        };
      },
    );
  },
};
