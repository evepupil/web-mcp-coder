import type {
  PermissionScope,
  ProjectConfig,
  ProjectPermissions,
  SubagentExecutionMode,
} from '@wmc/shared';

export interface BuildSubagentPromptParams {
  readonly project: ProjectConfig;
  readonly userPrompt: string;
  readonly isNewSession: boolean;
  readonly publicMcpUrl: string | null;
  readonly mode?: SubagentExecutionMode | undefined;
  readonly pure?: boolean | undefined;
}

const ORDERED_SCOPES: readonly PermissionScope[] = ['read', 'write', 'deleteMove', 'exec'];

const SCOPE_DESCRIPTIONS: Readonly<Record<PermissionScope, string>> = {
  read: 'read（读取/列目录/搜索/Git 只读）',
  write: 'write（新建/覆盖/局部编辑文件）',
  deleteMove: 'deleteMove（删除/移动/重命名路径）',
  exec: 'exec（项目目录内执行命令）',
};

function splitPermissions(permissions: ProjectPermissions): {
  granted: PermissionScope[];
  denied: PermissionScope[];
} {
  const granted: PermissionScope[] = [];
  const denied: PermissionScope[] = [];

  for (const scope of ORDERED_SCOPES) {
    if (permissions[scope]) {
      granted.push(scope);
    } else {
      denied.push(scope);
    }
  }

  return { granted, denied };
}

/**
 * 构造发送给网页 AI 子代理的完整提示词：
 * - 纯净模式（pure=true）直接原样透传正文，不注入任何远程编程 MCP 或本地项目权限指令头；
 * - 标准模式新会话自动注入目标项目约束、已开放权限档位与改动汇总要求；
 * - 复用会话仅附加轻量项目提醒，避免每轮重复消耗上下文。
 */
export function buildSubagentPrompt(params: BuildSubagentPromptParams): string {
  const trimmedPrompt = params.userPrompt.trim();
  if (params.pure === true) {
    return trimmedPrompt;
  }
  const { project, isNewSession, publicMcpUrl } = params;

  if (!isNewSession) {
    return [
      `[会话续接 · 目标项目: ${project.alias}]`,
      `请继续在项目 "${project.alias}" 内完成以下要求，完成后简明列出本次修改文件与执行结果。`,
      '',
      trimmedPrompt,
    ].join('\n');
  }

  const { granted, denied } = splitPermissions(project.permissions);
  const grantedText =
    granted.length > 0 ? granted.map((scope) => SCOPE_DESCRIPTIONS[scope]).join('、') : '无';
  const deniedText = denied.length > 0 ? denied.join(', ') : '无';

  const headerLines = ['[Web MCP Coder 子代理任务指令]', `目标项目别名: ${project.alias}`];

  const description = project.description.trim();
  if (description.length > 0) {
    headerLines.push(`项目说明: ${description}`);
  }

  headerLines.push(`已开放权限: ${grantedText}`, `未开放权限: ${deniedText}`);

  const trimmedMcpUrl = publicMcpUrl?.trim() ?? '';
  if (trimmedMcpUrl.length > 0) {
    headerLines.push(`编程 MCP 地址: ${trimmedMcpUrl}`);
  }

  const mode = params.mode ?? 'chat';
  headerLines.push(
    '执行约束:',
    `1. 仅使用已挂载的远程编程 MCP 工具操作项目 "${project.alias}"（所有项目工具参数 project 均传 "${project.alias}"），禁止触碰其他项目。`,
    '2. 请遵守上述权限档位，不要尝试调用未开放权限对应的操作。',
    `3. 首步冷启动：开局优先调用 workspace_bootstrap(project="${project.alias}") 拉取项目规范、近期记忆、检查命令与可用技能索引；命中技能按需调 read_skill(name)。`,
  );
  if (mode === 'task') {
    headerLines.push(
      '4. 当前为云端沙箱任务模式：可充分使用云端虚拟机完成多步骤代码分析、脚本验证与测试，并与已挂载的远程 MCP 工具配合交付最终结果。',
      '5. 完成所有代码阅读、修改或验证后，直接输出清晰简短的改动摘要（涉及文件、关键修改、命令结果与遗留风险）。',
    );
  } else {
    headerLines.push(
      '4. 完成所有代码阅读、修改或验证后，直接输出清晰简短的改动摘要（涉及文件、关键修改、命令结果与遗留风险）。',
    );
  }

  headerLines.push('', '--- 任务内容 ---', trimmedPrompt);

  return headerLines.join('\n');
}

/**
 * 从首条用户任务文本提取简洁的会话标题，用于桌面端与 CLI 会话列表展示。
 */
export function buildSessionTitle(userPrompt: string, maxLength = 60): string {
  const firstLine =
    userPrompt
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '未命名会话';

  if (firstLine.length <= maxLength) {
    return firstLine;
  }
  return `${firstLine.slice(0, Math.max(1, maxLength - 1))}…`;
}
