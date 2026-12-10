import type { PluginCliCommandDefinition } from '@wmc/plugin-sdk';
import { GEMINI_WEB_PROVIDER_ID, WEBMCP_SUBAGENT_PLUGIN_ID } from '../constants.js';

const ACTION_BASE = `/api/plugins/${WEBMCP_SUBAGENT_PLUGIN_ID}/actions`;

/**
 * 声明挂载到 `wmc` CLI 的 `subagent` 扩展命令元数据，供 CLI 动态绑定子命令并转发至守护进程插件动作端点。
 */
export function createSubagentCliCommand(): PluginCliCommandDefinition {
  return {
    name: 'subagent',
    description: '管理并调度网页 AI 子代理（Gemini Web 等）',
    subcommands: [
      {
        name: 'status',
        description: '查看各网页 Provider 登录态与本机浏览器探测结果',
        actionEndpoint: `${ACTION_BASE}/provider_status`,
        method: 'POST',
        options: [
          {
            flags: '--verify',
            description: '拉起受控浏览器实时验证网页登录状态',
            defaultValue: false,
          },
        ],
      },
      {
        name: 'capacity',
        description: '查看子代理并发权重双池（40+10）、活跃标签页余量与按项目在途占用快照',
        actionEndpoint: `${ACTION_BASE}/capacity`,
        method: 'POST',
        options: [],
      },
      {
        name: 'login',
        description: '以无自动化标记的原生浏览器打开登录页并持久化登录态',
        actionEndpoint: `${ACTION_BASE}/login`,
        method: 'POST',
        options: [
          {
            flags: '-p, --provider <provider>',
            description: '目标网页 Provider ID',
            defaultValue: GEMINI_WEB_PROVIDER_ID,
          },
        ],
      },
      {
        name: 'run',
        description: '向网页子代理派发任务或复用已有会话继续追问',
        actionEndpoint: `${ACTION_BASE}/run`,
        method: 'POST',
        options: [
          {
            flags: '--project <alias>',
            description: '目标项目别名',
            required: true,
          },
          {
            flags: '--prompt <text>',
            description: '任务指令或追问内容',
            required: true,
          },
          {
            flags: '-p, --provider <provider>',
            description: '网页 Provider ID',
          },
          {
            flags: '-s, --session <sessionId>',
            description: '已有会话 ID（传入则续接上下文）',
          },
          {
            flags: '-m, --mode <mode>',
            description: '执行模式（chat 对话 / task 云端沙箱任务）',
          },
          {
            flags: '--model <model>',
            description: '可选模型档位（default / auto / hydrogen / neon / carbon）',
          },
          {
            flags: '--pure',
            description: '纯净模式：原样发送指令正文，不注入远程编程 MCP 与项目约束头',
          },
          {
            flags: '--priority <priority>',
            description: '容量池优先级（standard / reserved）',
          },
          {
            flags: '--ephemeral',
            description: '单轮临时会话：完成后自动关页并释放并发槽位',
          },
          {
            flags: '--weight <n>',
            description: '显式覆盖本轮并发权重消耗（默认 chat=1, task=4）',
          },
          {
            flags: '--async',
            description: '提交后立即返回 sessionId，配合 poll 查询进度与结果',
          },
          {
            flags: '--sync',
            description: '强制同步阻塞等待任务执行完成',
          },
          {
            flags: '--window-mode <mode>',
            description: '窗口模式（headless / headed）',
          },
        ],
      },
      {
        name: 'attach',
        description: '接管网页端已有对话（编号或链接）并登记到本地会话列表',
        actionEndpoint: `${ACTION_BASE}/attach_session`,
        method: 'POST',
        options: [
          {
            flags: '--conversation <idOrUrl>',
            description: '已有网页对话编号或完整链接',
            required: true,
          },
          {
            flags: '--project <alias>',
            description: '绑定到的本地项目别名',
            required: true,
          },
          {
            flags: '-p, --provider <provider>',
            description: '网页 Provider ID',
          },
          {
            flags: '-m, --mode <mode>',
            description: '执行模式（chat / task）',
          },
          {
            flags: '--pure',
            description: '纯净模式：标记后续续聊也不注入 MCP 与项目包装头',
          },
          {
            flags: '--title <title>',
            description: '自定义会话标题',
          },
          {
            flags: '--no-sync',
            description: '仅登记到本地，不立即打开网页同步历史',
          },
        ],
      },
      {
        name: 'inspect',
        description: '只读打开网页抓取会话实时状态、进度与历史问答记录',
        actionEndpoint: `${ACTION_BASE}/inspect_session`,
        method: 'POST',
        options: [
          {
            flags: '-s, --session <sessionId>',
            description: '已登记的本地会话 ID',
          },
          {
            flags: '--conversation <idOrUrl>',
            description: '未登记的网页对话编号或完整链接',
          },
          {
            flags: '--max-messages <n>',
            description: '返回最近的历史消息条数（默认 20）',
          },
          {
            flags: '--auto-confirm',
            description: '顺手点击挂起的权限或计划确认按钮',
            defaultValue: false,
          },
        ],
      },
      {
        name: 'poll',
        description: '查询子代理会话的实时执行进度与最新回复结果',
        actionEndpoint: `${ACTION_BASE}/poll_session`,
        method: 'POST',
        options: [
          {
            flags: '-s, --session <sessionId>',
            description: '待查询的会话 ID',
            required: true,
          },
          {
            flags: '--live',
            description: '主动只读打开网页拉取最新进度与结果',
            defaultValue: false,
          },
        ],
      },
      {
        name: 'sessions',
        description: '列出已保存的网页子代理会话',
        actionEndpoint: `${ACTION_BASE}/list_sessions`,
        method: 'POST',
        options: [
          {
            flags: '--project <alias>',
            description: '按目标项目别名筛选',
          },
          {
            flags: '-p, --provider <provider>',
            description: '按 Provider ID 筛选',
          },
          {
            flags: '--status <status>',
            description: '按会话状态筛选（idle / running / closed / error）',
          },
          {
            flags: '--priority <priority>',
            description: '按容量池优先级筛选（standard / reserved）',
          },
        ],
      },
      {
        name: 'close',
        description: '关闭指定子代理会话并释放对应标签页',
        actionEndpoint: `${ACTION_BASE}/close_session`,
        method: 'POST',
        options: [
          {
            flags: '-s, --session <sessionId>',
            description: '待关闭的会话 ID',
            required: true,
          },
        ],
      },
    ],
  };
}
