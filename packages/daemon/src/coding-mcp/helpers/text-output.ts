// 匹配 ANSI CSI/OSC 控制序列及常见单字节 ESC 转义
// biome-ignore lint/suspicious/noControlCharactersInRegex: 需要精确剥离终端 ESC 控制码以压缩上下文体积
const ANSI_ESCAPE_REGEX = /\x1B(?:\][^\x07]*(?:\x07|\x1B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

/**
 * 剥离命令输出中的终端颜色与光标控制（ANSI）转义序列，显著减少模型无效 Token 消耗。
 */
export function stripAnsi(text: string): string {
  if (!text.includes('\x1b')) {
    return text;
  }
  return text.replace(ANSI_ESCAPE_REGEX, '');
}

/**
 * 按 UTF-8 字节预算安全截取字符串前缀，逐 Unicode 码点前进避免劈裂多字节中文字符。
 */
export function sliceUtf8Prefix(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return '';
  }
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }

  let endIdx = 0;
  let bytes = 0;
  while (endIdx < text.length) {
    const cp = text.codePointAt(endIdx);
    if (cp === undefined) {
      break;
    }
    const charLen = cp > 0xffff ? 2 : 1;
    const ch = text.slice(endIdx, endIdx + charLen);
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) {
      break;
    }
    bytes += chBytes;
    endIdx += charLen;
  }
  return text.slice(0, endIdx);
}

/**
 * 按 UTF-8 字节预算安全截取字符串后缀（用于保留末尾关键报错堆栈），不劈裂多字节字符。
 */
export function sliceUtf8Suffix(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return '';
  }
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }

  let startIdx = text.length;
  let bytes = 0;
  while (startIdx > 0) {
    const prevIdx = startIdx - 1;
    const codeUnit = text.charCodeAt(prevIdx);
    const charStart =
      codeUnit >= 0xdc00 &&
      codeUnit <= 0xdfff &&
      prevIdx > 0 &&
      text.charCodeAt(prevIdx - 1) >= 0xd800 &&
      text.charCodeAt(prevIdx - 1) <= 0xdbff
        ? prevIdx - 1
        : prevIdx;
    const ch = text.slice(charStart, startIdx);
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) {
      break;
    }
    bytes += chBytes;
    startIdx = charStart;
  }
  return text.slice(startIdx);
}

export interface FoldedTextResult {
  readonly text: string;
  readonly truncated: boolean;
  readonly originalBytes: number;
}

/**
 * 当输出超出字节上限时保留头部上下文与尾部根因错误，折叠中间冗长进度/构建噪音。
 */
export function foldHeadTailBytes(
  text: string,
  maxBytes: number,
  headBytes: number,
  tailBytes: number,
): FoldedTextResult {
  const originalBytes = Buffer.byteLength(text, 'utf8');
  if (originalBytes <= maxBytes) {
    return { text, truncated: false, originalBytes };
  }

  const head = sliceUtf8Prefix(text, headBytes);
  const tail = sliceUtf8Suffix(text, tailBytes);
  const headActual = Buffer.byteLength(head, 'utf8');
  const tailActual = Buffer.byteLength(tail, 'utf8');
  const omittedBytes = Math.max(0, originalBytes - headActual - tailActual);
  const marker = `\n... [已折叠中间 ${omittedBytes} bytes，保留头部 ${headActual}B + 尾部 ${tailActual}B / 原总长 ${originalBytes}B] ...\n`;
  return {
    text: `${head}${marker}${tail}`,
    truncated: true,
    originalBytes,
  };
}
