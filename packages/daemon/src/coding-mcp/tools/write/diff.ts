const MAX_LCS_MATRIX_CELLS = 250_000;

interface DiffOp {
  readonly kind: 'equal' | 'delete' | 'insert';
  readonly line: string;
  readonly oldLine: number;
  readonly newLine: number;
}

interface HunkRange {
  start: number;
  end: number;
}

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replaceAll('\r\n', '\n');
  const lines = normalized.split('\n');
  if (lines.at(-1) === '') {
    lines.pop();
  }
  return lines;
}

function computeMiddleOps(
  midA: readonly string[],
  midB: readonly string[],
  oldStartLine: number,
  newStartLine: number,
): DiffOp[] {
  const m = midA.length;
  const n = midB.length;
  const ops: DiffOp[] = [];

  if (m * n > MAX_LCS_MATRIX_CELLS) {
    // 超大整文件改写时退化为整块删旧加新，避免 DP 表占用过高内存
    let oldLine = oldStartLine;
    for (const line of midA) {
      ops.push({ kind: 'delete', line, oldLine, newLine: newStartLine });
      oldLine += 1;
    }
    let newLine = newStartLine;
    for (const line of midB) {
      ops.push({ kind: 'insert', line, oldLine, newLine });
      newLine += 1;
    }
    return ops;
  }

  const width = n + 1;
  const dp = new Int32Array((m + 1) * width);

  for (let i = m - 1; i >= 0; i -= 1) {
    const lineA = midA[i];
    for (let j = n - 1; j >= 0; j -= 1) {
      const lineB = midB[j];
      if (lineA === lineB) {
        dp[i * width + j] = (dp[(i + 1) * width + (j + 1)] ?? 0) + 1;
      } else {
        const skipA = dp[(i + 1) * width + j] ?? 0;
        const skipB = dp[i * width + (j + 1)] ?? 0;
        dp[i * width + j] = skipA >= skipB ? skipA : skipB;
      }
    }
  }

  let i = 0;
  let j = 0;
  let oldLine = oldStartLine;
  let newLine = newStartLine;

  while (i < m && j < n) {
    const lineA = midA[i];
    const lineB = midB[j];
    if (lineA !== undefined && lineA === lineB) {
      ops.push({ kind: 'equal', line: lineA, oldLine, newLine });
      i += 1;
      j += 1;
      oldLine += 1;
      newLine += 1;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)) {
      if (lineA !== undefined) {
        ops.push({ kind: 'delete', line: lineA, oldLine, newLine });
      }
      i += 1;
      oldLine += 1;
    } else {
      if (lineB !== undefined) {
        ops.push({ kind: 'insert', line: lineB, oldLine, newLine });
      }
      j += 1;
      newLine += 1;
    }
  }

  while (i < m) {
    const lineA = midA[i];
    if (lineA !== undefined) {
      ops.push({ kind: 'delete', line: lineA, oldLine, newLine });
    }
    i += 1;
    oldLine += 1;
  }

  while (j < n) {
    const lineB = midB[j];
    if (lineB !== undefined) {
      ops.push({ kind: 'insert', line: lineB, oldLine, newLine });
    }
    j += 1;
    newLine += 1;
  }

  return ops;
}

function buildDiffOps(beforeLines: readonly string[], afterLines: readonly string[]): DiffOp[] {
  let prefixLen = 0;
  const minLen = Math.min(beforeLines.length, afterLines.length);
  while (prefixLen < minLen && beforeLines[prefixLen] === afterLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    beforeLines[beforeLines.length - 1 - suffixLen] ===
      afterLines[afterLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefixLen; i += 1) {
    const line = beforeLines[i];
    if (line !== undefined) {
      ops.push({ kind: 'equal', line, oldLine: i + 1, newLine: i + 1 });
    }
  }

  const midA = beforeLines.slice(prefixLen, beforeLines.length - suffixLen);
  const midB = afterLines.slice(prefixLen, afterLines.length - suffixLen);
  const middleOps = computeMiddleOps(midA, midB, prefixLen + 1, prefixLen + 1);
  for (const op of middleOps) {
    ops.push(op);
  }

  const suffixOldStart = beforeLines.length - suffixLen;
  const suffixNewStart = afterLines.length - suffixLen;
  for (let i = 0; i < suffixLen; i += 1) {
    const line = beforeLines[suffixOldStart + i];
    if (line !== undefined) {
      ops.push({
        kind: 'equal',
        line,
        oldLine: suffixOldStart + i + 1,
        newLine: suffixNewStart + i + 1,
      });
    }
  }

  return ops;
}

function formatHunk(slice: readonly DiffOp[]): string[] {
  const firstOp = slice[0];
  if (firstOp === undefined) {
    return [];
  }

  let oldCount = 0;
  let newCount = 0;
  let firstOldLine: number | null = null;
  let firstNewLine: number | null = null;

  for (const op of slice) {
    if (op.kind !== 'insert') {
      oldCount += 1;
      if (firstOldLine === null) {
        firstOldLine = op.oldLine;
      }
    }
    if (op.kind !== 'delete') {
      newCount += 1;
      if (firstNewLine === null) {
        firstNewLine = op.newLine;
      }
    }
  }

  const oldStart = oldCount === 0 ? Math.max(0, firstOp.oldLine - 1) : (firstOldLine ?? 1);
  const newStart = newCount === 0 ? Math.max(0, firstOp.newLine - 1) : (firstNewLine ?? 1);

  const lines: string[] = [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`];
  for (const op of slice) {
    const prefix = op.kind === 'delete' ? '-' : op.kind === 'insert' ? '+' : ' ';
    lines.push(`${prefix}${op.line}`);
  }
  return lines;
}

/**
 * 生成标准 unified diff 文本，供日志详情抽屉直接渲染变更块；无差异时返回空字符串。
 */
export function buildUnifiedDiff(
  filePath: string,
  before: string,
  after: string,
  contextLines = 3,
): string {
  if (before === after) {
    return '';
  }

  const beforeLines = splitLines(before);
  const afterLines = splitLines(after);
  const ops = buildDiffOps(beforeLines, afterLines);
  const safeContext = Math.max(0, Math.floor(contextLines));

  const changeIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    const op = ops[idx];
    if (op !== undefined && op.kind !== 'equal') {
      changeIndices.push(idx);
    }
  }

  if (changeIndices.length === 0) {
    return '';
  }

  const hunks: HunkRange[] = [];
  for (const changeIdx of changeIndices) {
    const rangeStart = Math.max(0, changeIdx - safeContext);
    const rangeEnd = Math.min(ops.length - 1, changeIdx + safeContext);
    const prev = hunks.at(-1);

    if (prev !== undefined && rangeStart <= prev.end + 1) {
      prev.end = Math.max(prev.end, rangeEnd);
    } else {
      hunks.push({ start: rangeStart, end: rangeEnd });
    }
  }

  const normalizedPath = filePath.replaceAll('\\', '/').replace(/^\/+/, '');
  const output: string[] = [`--- a/${normalizedPath}`, `+++ b/${normalizedPath}`];

  for (const hunk of hunks) {
    const hunkLines = formatHunk(ops.slice(hunk.start, hunk.end + 1));
    for (const line of hunkLines) {
      output.push(line);
    }
  }

  return output.join('\n');
}
