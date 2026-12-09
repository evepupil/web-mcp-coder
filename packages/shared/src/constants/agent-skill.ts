export const AGENT_SKILL_NAME = 'web-mcp-coder';

export const WEB_MCP_CODER_SKILL_MD = `---
name: web-mcp-coder
description: >-
  Delegate coding, codebase investigation, refactoring, or long-running autonomous
  tasks to Web Gemini (Chat or Task/Work sandbox mode) with direct local project
  access through Web MCP Coder. Use when the user asks to let Web Gemini handle a
  task, wants to offload heavy exploration or module implementation to their high-quota
  Gemini Web account, or wants to resume an existing Web Gemini coding session.
---

# Web MCP Coder

Web MCP Coder lets you invoke Web Gemini (\`gemini.google.com\`) as a remote coding tool
that reads, edits, searches, and runs commands in the user's authorized local project
directories over Cloudflare Tunnel + Remote Coding MCP.

## When to Use This Tool

- The user explicitly asks to send work to Web Gemini, Work mode, or \`web-mcp-coder\`.
- You want to offload deep codebase analysis, multi-file feature implementation, second-opinion code review, or large refactors while preserving local agent context/quota.
- You want to follow up on an earlier Web Gemini task using its \`sessionId\`.

Do **not** edit the exact same files locally while an active Web Gemini turn is modifying them—wait for the turn to finish, then review local changes yourself.

## Invocation Channels

Prefer the **Local Control MCP** tools when connected (\`wmc mcp-local\`):
- \`wmc_list_enabled_projects\`
- \`subagent_provider_status\`
- \`subagent_run\`
- \`subagent_attach_session\`
- \`subagent_inspect_session\`
- \`subagent_poll\`
- \`subagent_list_sessions\`
- \`subagent_close_session\`

If Local Control MCP is not mounted in your environment, use the \`wmc\` CLI with \`--json\`:
- \`wmc --json project list\`
- \`wmc --json tunnel status\` / \`wmc --json tunnel start\`
- \`wmc --json subagent status\`
- \`wmc --json subagent run --project <alias> ...\`
- \`wmc --json subagent attach <idOrUrl> --project <alias>\`
- \`wmc --json subagent inspect <sessionIdOrWebId>\`
- \`wmc --json subagent poll <sessionId> [--live] --wait\`
- \`wmc --json subagent sessions\` / \`wmc --json subagent close <sessionId>\`

## Pre-Flight Checklist (Do Before Running)

1. **Verify project & permissions**: Call \`wmc_list_enabled_projects\` (or \`wmc --json project list\`). Pick the exact enabled project \`alias\` and check \`permissions\` (\`read\`, \`write\`, \`deleteMove\`, \`exec\`). Never ask Web Gemini to delete files or run tests if \`deleteMove\` or \`exec\` is \`false\`.
2. **Verify browser login**: Call \`subagent_provider_status\` (or \`wmc --json subagent status\`). If \`gemini-web\` is not logged in, stop and ask the user to sign in via the workbench ("扩展 → 子代理会话 → 启动浏览器登录") or \`wmc subagent login\`.
3. **Verify public tunnel (when shell is available)**: Web Gemini reaches local files through Cloudflare Tunnel. Run \`wmc --json tunnel status\`; if \`stopped\`, start it with \`wmc --json tunnel start\` (or ask the user to start the tunnel in the workbench).

## Choosing Mode: \`chat\` vs \`task\` (Work Mode)

| Mode | Best For | Execution & Return Behavior |
| :--- | :--- | :--- |
| \`chat\` | Quick questions, focused reviews, single-file edits | Synchronous by default; returns \`reply\` and \`toolChanges\` when done. |
| \`task\` | **Work mode (cloud sandbox)**: multi-file builds, deep investigation, iterative verification | Asynchronous by default; immediately returns \`sessionId\` with \`status: "running"\`. Poll with \`subagent_poll\` until finished. |

Optional controls:
- \`model\`: \`default\` (keep page selection), \`auto\`, \`hydrogen\`, \`neon\`, or \`carbon\`.
- \`pure\`: set \`true\` (\`--pure\` in CLI) for pure cloud-sandbox / Google Drive / standalone Work tasks that do **not** edit local files via Remote Coding MCP — sends \`prompt\` verbatim without injecting any MCP/project header and persists across follow-up turns.
- \`windowMode\`: \`headless\` (background) or \`headed\` (visible browser window for debugging or CAPTCHA/login checks).
- \`async\`: set \`true\` or \`false\` explicitly to override the mode default.

## Standard Execution Workflow

1. **Dispatch the task** via \`subagent_run\`:
   - Pass \`project\` (exact alias), \`prompt\`, and \`mode\` (\`chat\` or \`task\`).
   - Craft a clear, self-contained \`prompt\`:
     - State the exact goal, relevant file/module scope, constraints, and acceptance checks.
     - In \`task\` (Work) mode, explicitly remind Web Gemini: *"Use the remote coding MCP tools for all reads and edits in the local project; do not leave final code edits only inside the cloud sandbox VM."*
     - Ask for a concise summary of modified files, verification commands run, and any remaining risks.
2. **Collect results (for async / \`task\` runs)**:
   - Call \`subagent_poll\` with the returned \`sessionId\` every 5–10 seconds (or run \`wmc --json subagent poll <sessionId> --wait\`) while \`status === "running"\`.
   - Note \`progressText\` to report live progress to the user instead of guessing.
3. **Take over or inspect an existing web conversation**:
   - When the user provides an existing Gemini conversation ID or URL, call \`subagent_attach_session\` (or \`wmc --json subagent attach <idOrUrl> --project <alias>\`) to register it locally and sync its live status and history, then continue with \`subagent_run\` using the returned \`sessionId\`.
   - Call \`subagent_inspect_session\` (or \`wmc --json subagent inspect <sessionIdOrWebId>\`) anytime for read-only live status, pending confirmation checks, and recent Q&A history.
4. **Follow up or close**:
   - If changes are incomplete or tests fail, call \`subagent_run\` again with the **same \`sessionId\`** to iterate in context rather than opening a fresh session.
   - Once the task is finished and no further follow-up is needed, call \`subagent_close_session\` to release the browser tab.
5. **Verify locally before reporting**:
   - Inspect \`toolChanges\`, check \`git status\` / \`git diff\`, and run local project checks/tests yourself before claiming success to the user.

## Mounted Plugin Sub-Skills

Load the relevant reference playbook before relying on plugin-specific modes or handling platform edge cases:
- [WebMCP Subagent & Gemini Web](./references/webmcp-subagent.md) — \`chat\` vs \`task\` (Work) mode characteristics, shared cloud VM sandbox rules, Google Drive auto-sync fallback when local MCP is disconnected, and session recovery.
`;
