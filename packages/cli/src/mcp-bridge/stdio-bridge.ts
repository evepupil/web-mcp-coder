import { createInterface } from 'node:readline';
import { type EnsureDaemonOptions, ensureDaemonRunning } from '../client/daemon-launcher.js';

type JsonRpcId = string | number | null;

interface ParsedRpcMeta {
  readonly hasId: boolean;
  readonly id: JsonRpcId;
}

interface JsonRpcErrorEnvelope {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId;
  readonly error: {
    readonly code: number;
    readonly message: string;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractRpcMeta(parsed: unknown): ParsedRpcMeta {
  if (!isRecord(parsed) || !('id' in parsed)) {
    return { hasId: false, id: null };
  }
  const rawId = parsed.id;
  if (typeof rawId === 'string' || typeof rawId === 'number' || rawId === null) {
    return { hasId: true, id: rawId };
  }
  return { hasId: true, id: null };
}

function writeJsonLine(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function writeJsonRpcError(id: JsonRpcId, code: number, message: string): void {
  const envelope: JsonRpcErrorEnvelope = {
    jsonrpc: '2.0',
    id,
    error: { code, message },
  };
  writeJsonLine(envelope);
}

function emitSerializedMessage(rawPayload: string): void {
  const trimmed = rawPayload.trim();
  if (trimmed.length === 0) {
    return;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    writeJsonLine(parsed);
  } catch {
    // 非标准 JSON 文本时做单行折叠兜底，避免破坏 stdio 按行分帧约定
    process.stdout.write(`${trimmed.replace(/\r?\n/g, ' ')}\n`);
  }
}

async function consumeSseResponse(
  response: Response,
  onEventData: (data: string) => void,
): Promise<void> {
  if (response.body === null) {
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let dataLines: string[] = [];

  const flushEvent = (): void => {
    if (dataLines.length === 0) {
      return;
    }
    const payload = dataLines.join('\n');
    dataLines = [];
    onEventData(payload);
  };

  const processLine = (line: string): void => {
    const cleaned = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (cleaned.length === 0) {
      flushEvent();
      return;
    }
    if (cleaned.startsWith(':')) {
      return;
    }
    if (cleaned.startsWith('data:')) {
      const value = cleaned.startsWith('data: ') ? cleaned.slice(6) : cleaned.slice(5);
      dataLines.push(value);
    }
  };

  while (true) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      processLine(buffer.slice(0, newlineIdx));
      buffer = buffer.slice(newlineIdx + 1);
      newlineIdx = buffer.indexOf('\n');
    }
  }

  buffer += decoder.decode();
  if (buffer.length > 0) {
    processLine(buffer);
  }
  flushEvent();
}

function extractHttpErrorMessage(status: number, rawBody: string): string {
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) {
    return `本地主控 MCP 返回异常状态（HTTP ${status}）`;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
        return parsed.error.message;
      }
      if (typeof parsed.message === 'string' && parsed.message.length > 0) {
        return parsed.message;
      }
    }
  } catch {
    // 非 JSON 错误体直接透传截断文本
  }
  return trimmed.slice(0, 300);
}

/**
 * 本地主控 MCP Stdio <-> Streamable HTTP 桥接器。
 * 从 stdin 逐行读取 JSON-RPC 消息并转发至本地守护进程 `/local-mcp`，将响应逐行写回 stdout。
 */
export async function runLocalMcpStdioBridge(options?: EnsureDaemonOptions): Promise<void> {
  const connection = await ensureDaemonRunning(options);
  const endpoint = `${connection.baseUrl}/local-mcp`;
  let mcpSessionId: string | null = null;

  const forwardMessage = async (rawLine: string): Promise<void> => {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      return;
    }

    let parsedInput: unknown;
    try {
      parsedInput = JSON.parse(trimmed);
    } catch {
      writeJsonRpcError(null, -32700, 'Parse error: 无效的 JSON-RPC 请求行');
      return;
    }

    const meta = extractRpcMeta(parsedInput);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'X-Wmc-Token': connection.token,
    };
    if (mcpSessionId !== null) {
      headers['Mcp-Session-Id'] = mcpSessionId;
    }

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: trimmed,
      });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      if (meta.hasId) {
        writeJsonRpcError(meta.id, -32603, `连接本地守护进程失败: ${reason}`);
      } else {
        process.stderr.write(`[wmc mcp-local] 转发通知失败: ${reason}\n`);
      }
      return;
    }

    const nextSessionId = response.headers.get('mcp-session-id')?.trim();
    if (nextSessionId && nextSessionId.length > 0) {
      mcpSessionId = nextSessionId;
    }

    // JSON-RPC 通知类消息通常返回 202 Accepted 或 204 No Content，无需向 stdout 写空行
    if (response.status === 202 || response.status === 204) {
      return;
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (!response.ok) {
      const errorText = await response.text();
      if (meta.hasId) {
        try {
          const parsedErr: unknown = JSON.parse(errorText);
          if (isRecord(parsedErr) && parsedErr.jsonrpc === '2.0' && 'error' in parsedErr) {
            writeJsonLine({ ...parsedErr, id: meta.id });
            return;
          }
        } catch {
          // 降级为标准 JSON-RPC 传输错误封装
        }
        writeJsonRpcError(meta.id, -32603, extractHttpErrorMessage(response.status, errorText));
      } else {
        const message = extractHttpErrorMessage(response.status, errorText);
        process.stderr.write(`[wmc mcp-local] HTTP ${response.status}: ${message}\n`);
      }
      return;
    }

    if (contentType.includes('text/event-stream')) {
      await consumeSseResponse(response, (data) => {
        emitSerializedMessage(data);
      });
      return;
    }

    const bodyText = await response.text();
    emitSerializedMessage(bodyText);
  };

  const inFlight = new Set<Promise<void>>();
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Number.POSITIVE_INFINITY,
  });

  await new Promise<void>((resolveBridge) => {
    rl.on('line', (line) => {
      const task = forwardMessage(line)
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          process.stderr.write(`[wmc mcp-local] 未预期桥接异常: ${reason}\n`);
        })
        .finally(() => {
          inFlight.delete(task);
        });
      inFlight.add(task);
    });

    rl.on('close', () => {
      void Promise.allSettled(Array.from(inFlight)).then(() => {
        resolveBridge();
      });
    });
  });
}
