export interface AuthorizePageViewModel {
  readonly clientName: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly scope: string;
  readonly state?: string | undefined;
  readonly errorMessage?: string | undefined;
}

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char] ?? char);
}

const PAGE_STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: #f5f5f5;
    color: #171717;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.5;
  }
  .card {
    width: 100%;
    max-width: 380px;
    padding: 24px;
    background: #ffffff;
    border: 1px solid #e5e5e5;
    border-radius: 10px;
  }
  h1 {
    margin: 0 0 16px;
    font-size: 18px;
    font-weight: 600;
  }
  .meta {
    margin: 0 0 16px;
    padding: 10px 12px;
    background: #fafafa;
    border: 1px solid #ececec;
    border-radius: 6px;
    font-size: 13px;
    color: #525252;
    word-break: break-all;
  }
  .meta strong { color: #171717; }
  .error {
    margin: 0 0 16px;
    padding: 10px 12px;
    background: #fef2f2;
    border: 1px solid #fecaca;
    border-radius: 6px;
    color: #b91c1c;
    font-size: 13px;
  }
  label {
    display: block;
    margin-bottom: 6px;
    font-weight: 500;
  }
  input[type="password"] {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid #d4d4d4;
    border-radius: 6px;
    font-size: 14px;
  }
  input[type="password"]:focus {
    outline: 2px solid #2563eb;
    outline-offset: 1px;
    border-color: #2563eb;
  }
  button {
    width: 100%;
    margin-top: 16px;
    padding: 10px 16px;
    border: 0;
    border-radius: 6px;
    background: #171717;
    color: #ffffff;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
  }
  button:hover { background: #262626; }
`;

export function renderAuthorizePage(view: AuthorizePageViewModel): string {
  const escapedClientName = escapeHtml(view.clientName);
  const escapedClientId = escapeHtml(view.clientId);
  const escapedRedirectUri = escapeHtml(view.redirectUri);
  const escapedCodeChallenge = escapeHtml(view.codeChallenge);
  const escapedCodeChallengeMethod = escapeHtml(view.codeChallengeMethod);
  const escapedScope = escapeHtml(view.scope);
  const escapedState = view.state !== undefined ? escapeHtml(view.state) : '';
  const errorBlock =
    view.errorMessage !== undefined
      ? `<div class="error" role="alert">${escapeHtml(view.errorMessage)}</div>`
      : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Web MCP Coder 授权确认</title>
  <style>${PAGE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>授权接入确认</h1>
    <div class="meta">客户端：<strong>${escapedClientName}</strong></div>
    ${errorBlock}
    <form method="post" action="/oauth/authorize" autocomplete="off">
      <input type="hidden" name="response_type" value="code" />
      <input type="hidden" name="client_id" value="${escapedClientId}" />
      <input type="hidden" name="redirect_uri" value="${escapedRedirectUri}" />
      <input type="hidden" name="code_challenge" value="${escapedCodeChallenge}" />
      <input type="hidden" name="code_challenge_method" value="${escapedCodeChallengeMethod}" />
      <input type="hidden" name="scope" value="${escapedScope}" />
      <input type="hidden" name="state" value="${escapedState}" />
      <label for="passcode">本地授权口令</label>
      <input id="passcode" name="passcode" type="password" required autofocus />
      <button type="submit">允许接入</button>
    </form>
  </main>
</body>
</html>`;
}

export function renderAuthorizeErrorPage(message: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Web MCP Coder 授权失败</title>
  <style>${PAGE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>授权请求无效</h1>
    <div class="error" role="alert">${escapeHtml(message)}</div>
  </main>
</body>
</html>`;
}
