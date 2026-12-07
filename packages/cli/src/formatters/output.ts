import type { ActivityLogEntry, ProjectPermissions, ToolCallStatus } from '@wmc/shared';

function isFullWidthCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0x3247 && codePoint !== 0x303f) ||
      (codePoint >= 0x3250 && codePoint <= 0x4dbf) ||
      (codePoint >= 0x4e00 && codePoint <= 0xa4c6) ||
      (codePoint >= 0xa960 && codePoint <= 0xa97c) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6b) ||
      (codePoint >= 0xff01 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd))
  );
}

function measureDisplayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code !== undefined) {
      width += isFullWidthCodePoint(code) ? 2 : 1;
    }
  }
  return width;
}

function padEndDisplay(text: string, targetWidth: number): string {
  const padding = targetWidth - measureDisplayWidth(text);
  return padding > 0 ? `${text}${' '.repeat(padding)}` : text;
}

function padStartDisplay(text: string, targetWidth: number): string {
  const padding = targetWidth - measureDisplayWidth(text);
  return padding > 0 ? `${' '.repeat(padding)}${text}` : text;
}

export function sanitizeSingleLine(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').trim();
}

export function truncateText(text: string, maxLength: number): string {
  const normalized = sanitizeSingleLine(text);
  if (normalized.length <= maxLength) {
    return normalized;
  }
  if (maxLength <= 3) {
    return normalized.slice(0, maxLength);
  }
  return `${normalized.slice(0, maxLength - 3)}...`;
}

export function formatDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return '0ms';
  }
  if (durationMs > 0 && durationMs < 1) {
    return `${durationMs.toFixed(1)}ms`;
  }
  return `${Math.round(durationMs)}ms`;
}

export function formatPermissions(permissions: ProjectPermissions): string {
  const r = permissions.read ? 'R' : '-';
  const w = permissions.write ? 'W' : '-';
  const d = permissions.deleteMove ? 'D' : '-';
  const x = permissions.exec ? 'X' : '-';
  return `${r} ${w} ${d} ${x}`;
}

function formatStatusLabel(status: ToolCallStatus): string {
  switch (status) {
    case 'success':
      return '[OK]';
    case 'denied':
      return '[DENIED]';
    case 'out_of_bounds':
      return '[OOB]';
    case 'error':
      return '[ERROR]';
  }
}

function formatLogTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  const hh = String(parsed.getHours()).padStart(2, '0');
  const mm = String(parsed.getMinutes()).padStart(2, '0');
  const ss = String(parsed.getSeconds()).padStart(2, '0');
  const ms = String(parsed.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function formatLogLine(entry: ActivityLogEntry): string {
  const time = formatLogTimestamp(entry.timestamp);
  const status = padEndDisplay(formatStatusLabel(entry.status), 8);
  const duration = padStartDisplay(formatDurationMs(entry.durationMs), 7);
  const project = padEndDisplay(entry.projectAlias ?? '-', 16);
  const tool = padEndDisplay(entry.toolName, 18);
  const target = truncateText(entry.targetSummary, 72);
  const suffix =
    entry.status !== 'success' && entry.errorCode !== null ? ` (${entry.errorCode})` : '';
  return `${time}  ${status}  ${duration}  ${project}  ${tool}  ${target}${suffix}`;
}

export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const colCount = headers.length;
  if (colCount === 0) {
    return '';
  }

  const widths: number[] = headers.map((header) => measureDisplayWidth(header));
  const sanitizedRows = rows.map((row) =>
    headers.map((_, colIdx) => sanitizeSingleLine(row[colIdx] ?? '')),
  );

  for (const row of sanitizedRows) {
    for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
      const cell = row[colIdx] ?? '';
      const current = widths[colIdx] ?? 0;
      const measured = measureDisplayWidth(cell);
      if (measured > current) {
        widths[colIdx] = measured;
      }
    }
  }

  const renderRow = (cells: readonly string[]): string =>
    cells
      .map((cell, colIdx) => {
        if (colIdx === colCount - 1) {
          return cell;
        }
        return padEndDisplay(cell, widths[colIdx] ?? 0);
      })
      .join('  ');

  const separator = widths.map((width) => '-'.repeat(Math.max(width, 3))).join('  ');
  const lines: string[] = [renderRow(headers), separator];
  for (const row of sanitizedRows) {
    lines.push(renderRow(row));
  }
  return lines.join('\n');
}

export function formatKeyValue(entries: readonly (readonly [string, string])[]): string {
  if (entries.length === 0) {
    return '';
  }
  let maxKeyWidth = 0;
  for (const [key] of entries) {
    const width = measureDisplayWidth(key);
    if (width > maxKeyWidth) {
      maxKeyWidth = width;
    }
  }
  return entries
    .map(([key, value]) => `${padEndDisplay(`${key}:`, maxKeyWidth + 1)}  ${value}`)
    .join('\n');
}

export function printJsonOrText(data: unknown, asJson: boolean, renderText: () => string): void {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  const text = renderText();
  if (text.length === 0) {
    return;
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}
