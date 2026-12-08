import { describe, expect, it } from 'vitest';
import {
  buildWindowsLaunchScript,
  formatNonInteractiveDesktopError,
  formatWindowsArgumentList,
  isInteractiveWindowsDesktop,
  parseWindowsBrowserLaunchOutput,
  quoteWindowsArgument,
} from '../windows-launch.js';

describe('quoteWindowsArgument & formatWindowsArgumentList', () => {
  it('普通无空格参数保持原样，不额外包裹引号', () => {
    expect(
      quoteWindowsArgument('--user-data-dir=C:\\Users\\zhoutao\\.web-mcp-coder\\profiles\\gemini'),
    ).toBe('--user-data-dir=C:\\Users\\zhoutao\\.web-mcp-coder\\profiles\\gemini');
    expect(quoteWindowsArgument('https://gemini.google.com/app')).toBe(
      'https://gemini.google.com/app',
    );
  });

  it('包含空格的路径参数按 Win32 规则包裹双引号，避免 PowerShell Start-Process 拆断路径', () => {
    expect(
      quoteWindowsArgument('--user-data-dir=C:\\Users\\Zhou Tao\\.web-mcp-coder\\profiles\\gemini'),
    ).toBe('"--user-data-dir=C:\\Users\\Zhou Tao\\.web-mcp-coder\\profiles\\gemini"');
  });

  it('处理空字符串、末尾反斜杠与内嵌双引号转义', () => {
    expect(quoteWindowsArgument('')).toBe('""');
    expect(quoteWindowsArgument('C:\\Users\\Zhou Tao\\dir\\')).toBe(
      '"C:\\Users\\Zhou Tao\\dir\\\\"',
    );
    expect(quoteWindowsArgument('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteWindowsArgument('a\\"b')).toBe('"a\\\\\\"b"');
  });

  it('正确拼接完整登录浏览器启动参数串', () => {
    const formatted = formatWindowsArgumentList([
      '--user-data-dir=C:\\Users\\Zhou Tao\\.web-mcp-coder\\profiles\\gemini-web',
      '--no-first-run',
      '--no-default-browser-check',
      '--new-window',
      'https://gemini.google.com/app',
    ]);

    expect(formatted).toBe(
      '"--user-data-dir=C:\\Users\\Zhou Tao\\.web-mcp-coder\\profiles\\gemini-web" --no-first-run --no-default-browser-check --new-window https://gemini.google.com/app',
    );
  });
});

describe('isInteractiveWindowsDesktop', () => {
  it('仅 WinSta0\\Default（忽略大小写）判定为可交互桌面', () => {
    expect(isInteractiveWindowsDesktop({ windowStation: 'WinSta0', desktop: 'Default' })).toBe(
      true,
    );
    expect(isInteractiveWindowsDesktop({ windowStation: 'winsta0', desktop: 'default' })).toBe(
      true,
    );
  });

  it('隔离虚拟桌面与 Windows 服务会话判定为不可交互', () => {
    expect(
      isInteractiveWindowsDesktop({
        windowStation: 'WinSta0',
        desktop: 'exebox-YDPXMTDGAE22Y4NEWN47SKSFI3',
      }),
    ).toBe(false);
    expect(
      isInteractiveWindowsDesktop({
        windowStation: 'Service-0x0-3e7$',
        desktop: 'Default',
      }),
    ).toBe(false);
    expect(isInteractiveWindowsDesktop({ windowStation: '', desktop: '' })).toBe(false);
  });
});

describe('parseWindowsBrowserLaunchOutput', () => {
  it('解析隔离桌面拦截 JSON 输出', () => {
    const stdout = [
      '',
      '{"status":"non_interactive_desktop","windowStation":"WinSta0","desktop":"exebox-ABC123"}',
      '',
    ].join('\r\n');

    expect(parseWindowsBrowserLaunchOutput(stdout)).toEqual({
      status: 'non_interactive_desktop',
      desktop: {
        windowStation: 'WinSta0',
        desktop: 'exebox-ABC123',
      },
    });
  });

  it('解析正常拉起后的 JSON PID 或空 PID', () => {
    expect(parseWindowsBrowserLaunchOutput('{"status":"launched","pid":42100}\n')).toEqual({
      status: 'launched',
      pid: 42100,
    });
    expect(parseWindowsBrowserLaunchOutput('{"status":"launched","pid":null}\n')).toEqual({
      status: 'launched',
      pid: null,
    });
    expect(parseWindowsBrowserLaunchOutput('12345\r\n')).toEqual({
      status: 'launched',
      pid: 12345,
    });
    expect(parseWindowsBrowserLaunchOutput('')).toEqual({
      status: 'launched',
      pid: null,
    });
  });
});

describe('formatNonInteractiveDesktopError & buildWindowsLaunchScript', () => {
  it('生成的错误提示包含隔离桌面标识与重启指引', () => {
    const message = formatNonInteractiveDesktopError({
      windowStation: 'WinSta0',
      desktop: 'exebox-TEST',
    });

    expect(message).toContain('WinSta0\\exebox-TEST');
    expect(message).toContain('普通终端');
  });

  it('构造的启动脚本包含桌面探测与环境变量传参逻辑', () => {
    const script = buildWindowsLaunchScript();
    expect(script).toContain('GetProcessWindowStation');
    expect(script).toContain('GetThreadDesktop');
    expect(script).toContain('WMC_LOGIN_BROWSER_ARGS_STR');
  });
});
