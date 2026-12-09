import type { PluginSubSkillDefinition } from '@wmc/plugin-sdk';

export const WEBMCP_SUBAGENT_SUB_SKILL_ID = 'webmcp-subagent';

export const WEBMCP_SUBAGENT_SUB_SKILL_MD = `# WebMCP Subagent & Gemini Web Playbook

Plugin ID: \`webmcp-subagent\` · Primary Provider: \`gemini-web\` (\`https://gemini.google.com\`)

This sub-skill documents execution modes, browser session mechanics, and Gemini Web
platform behaviors so the main AI can dispatch reliable tasks and handle edge cases.

## 1. Execution Modes: \`chat\` vs \`task\` (Work Mode)

| Aspect | \`chat\` Mode | \`task\` Mode (Gemini Work) |
| :--- | :--- | :--- |
| Default dispatch | Synchronous (blocks until reply finishes) | Asynchronous (returns \`sessionId\` immediately; poll via \`subagent_poll\`) |
| Timeout budget | 10 minutes default | 30 minutes default |
| Execution environment | Conversational turn; relies on Remote Coding MCP for all code/file work | Built-in cloud Linux VM sandbox + Remote Coding MCP |
| Model selector | Respects \`model\` (\`auto\`, \`hydrogen\`, \`neon\`, \`carbon\`) | May lock to Gemini's default Work model; falls back gracefully if locked |
| Best suited for | Quick Q&A, focused review, small single-file edits | Multi-file implementation, heavy analysis, scripting, iterative fixes |

## 2. Gemini Web Platform Characteristics (Critical)

### A. Cloud VM Sandbox Is Shared Across All Sessions
- Gemini Work mode runs inside a **single cloud VM workspace shared across all conversations/sessions** for the signed-in Google account (not a fresh isolated VM per chat).
- Files created or modified by previous Work sessions remain visible in the cloud VM.
- **What to do**:
  - When delegating temporary scripts or builds in \`task\` mode, instruct Gemini to isolate scratch files under a task-specific temp folder (for example \`/tmp/wmc-<project>-<task>\`) and never assume pre-existing VM files belong to the current repo.
  - When running multiple \`task\` sessions in parallel, keep their target files and cloud scratch folders disjoint.

### B. Google Drive Auto-Sync When Local MCP Is Disconnected
- If Gemini Work has **no active connection to the local Remote Coding MCP** (for example, Cloudflare Tunnel is stopped, the remote MCP URL was not added/authorized in Gemini Web settings, or tunnel auth failed), Work mode still finishes coding inside its cloud sandbox and **automatically syncs generated files to Google Drive**.
- Gemini states in its reply which Google Drive file name or folder the output was synced to.
- **How to handle this**:
  - Always inspect \`toolChanges\` after \`subagent_run\` / \`subagent_poll\` finishes.
  - If \`toolChanges\` is empty and Gemini reports syncing to Google Drive:
    1. If a local Google Drive tool (such as \`gdrive\`) is available, locate and download those Drive files into the local project directory, then verify locally.
    2. Otherwise, report the exact Google Drive file reference from Gemini's reply to the user and remind them to check \`wmc tunnel status\` and Remote Coding MCP mounting in Gemini Web.
  - When Remote Coding MCP **is** connected, explicitly instruct Gemini in \`prompt\`: *"Use the remote coding MCP tools for all reads and edits in the local project; do not leave final edits only in the cloud VM or Google Drive."*

### C. Browser Session Pool & Auto-Confirmation
- **Browser lifecycle**: One persistent real Chrome/Edge profile per provider (\`~/.web-mcp-coder/profiles/gemini-web\`). Idle browser processes close after 15 minutes while preserving \`sessionId\` and \`conversationUrl\` in SQLite for seamless resumption.
- **Queueing**: Turns on the same \`sessionId\` execute strictly FIFO; different \`sessionId\`s run concurrently in separate tabs.
- **Auto-confirm**: When \`autoConfirmToolDialog\` is enabled (default), the plugin automatically clicks official MCP "Allow/Run" dialogs and inline Work sandbox plan/permission buttons while skipping drawer/follow-up UI controls.
- **Recovery**:
  - On \`SUBAGENT_NOT_LOGGED_IN\` or unexpected login/CAPTCHA prompts, ask the user to run \`wmc subagent login\` (or retry with \`windowMode: "headed"\` / workbench "有头查看").
  - On \`SUBAGENT_BUSY\`, poll the active \`sessionId\` with \`subagent_poll\` instead of forcing a concurrent write on the same session.

### D. Taking Over Existing Web Conversations & Read-Only Inspection
- **Attach an existing Gemini Web chat/task**: When the user shares an existing Gemini conversation ID (for example \`976752fdcf02a9c1\`) or URL (\`https://gemini.google.com/app/976752fdcf02a9c1\`), call \`subagent_attach_session({ project, conversation })\` first.
  - It normalizes the URL, deduplicates against active local sessions on the same project, registers a local \`sessionId\`, and by default (\`sync: true\`) opens the web page read-only to capture the real title, live running/idle status, pending confirmation state, and recent turn history.
  - Once attached, pass the returned \`sessionId\` to \`subagent_run\` to seamlessly continue in the original conversation context without losing history.
- **Read-only live inspection**: Call \`subagent_inspect_session({ sessionId })\` (or pass \`conversation\` directly to peek without registering) to fetch live generation status, \`hasPendingConfirm\`, \`progressText\`, and chronological \`messages\` from the browser without sending a prompt.
- **Polling an externally running task**: For an attached conversation that is still running in Gemini Web (not started by the current daemon's queue), pass \`live: true\` to \`subagent_poll\` (or use \`wmc subagent poll <sessionId> --live --wait\`) so each poll reads fresh progress directly from the web page until completion.

### E. Pure Mode (\`pure: true\` / \`--pure\`) & Strict Work Mode Verification
- **Pure cloud-sandbox tasks (no local MCP)**: When the task runs strictly inside Gemini Work's cloud Linux VM / Google Drive (such as competitions, standalone analysis, or benchmarks) and does not need to modify local repo files over Remote Coding MCP, pass \`pure: true\` (or \`--pure\` via CLI) to \`subagent_run\` / \`subagent_attach_session\`.
  - Pure mode sends the user's \`prompt\` verbatim with zero MCP or project-permission header injection and is persisted on the session for subsequent follow-up turns.
- **No silent fallback to Chat**: When creating a new \`mode: "task"\` session, the plugin verifies that the page's Work/Task toggle actually became active before submitting; if the toggle cannot be found or verified, it aborts with a clear \`SUBAGENT_ERROR\` instead of silently sending the task as a normal chat.
`;

export function createSubagentSubSkill(): PluginSubSkillDefinition {
  return {
    id: WEBMCP_SUBAGENT_SUB_SKILL_ID,
    title: 'WebMCP Subagent & Gemini Web',
    summary:
      'Chat vs Task (Work) mode characteristics, shared cloud VM sandbox behavior, and Google Drive auto-sync handling.',
    content: WEBMCP_SUBAGENT_SUB_SKILL_MD,
  };
}
