import type { CSSProperties } from 'react';

export interface DiffViewerProps {
  readonly diffText: string;
}

type DiffLineKind = 'add' | 'remove' | 'hunk' | 'meta' | 'context';

interface ParsedDiffLine {
  readonly index: number;
  readonly text: string;
  readonly kind: DiffLineKind;
}

function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith('@@')) {
    return 'hunk';
  }
  if (line.startsWith('+++') || line.startsWith('---')) {
    return 'meta';
  }
  if (line.startsWith('+')) {
    return 'add';
  }
  if (line.startsWith('-')) {
    return 'remove';
  }
  return 'context';
}

function getLineStyle(kind: DiffLineKind): CSSProperties {
  switch (kind) {
    case 'add':
      return {
        backgroundColor: 'var(--accent-primary-soft)',
        color: 'var(--accent-primary)',
      };
    case 'remove':
      return {
        backgroundColor: 'var(--status-danger-soft)',
        color: 'var(--status-danger)',
      };
    case 'hunk':
      return {
        backgroundColor: 'var(--accent-indigo-soft)',
        color: 'var(--accent-indigo)',
        fontWeight: 500,
      };
    case 'meta':
      return {
        backgroundColor: 'var(--bg-subtle)',
        color: 'var(--text-muted)',
        fontWeight: 500,
      };
    case 'context':
      return {
        color: 'var(--text-secondary)',
      };
  }
}

export function DiffViewer({ diffText }: DiffViewerProps) {
  const lines: ParsedDiffLine[] = diffText.split(/\r?\n/).map((text, index) => ({
    index,
    text,
    kind: classifyDiffLine(text),
  }));

  return (
    <div
      style={{
        border: '1px solid var(--border-default)',
        borderRadius: 'var(--radius-sm)',
        backgroundColor: 'var(--bg-surface)',
        maxHeight: '320px',
        overflow: 'auto',
        fontFamily: 'var(--font-mono)',
        fontSize: '12px',
        lineHeight: '19px',
      }}
    >
      <div style={{ minWidth: 'max-content', padding: '4px 0' }}>
        {lines.map((line) => (
          <div
            key={line.index}
            style={{
              display: 'flex',
              padding: '0 10px',
              whiteSpace: 'pre',
              ...getLineStyle(line.kind),
            }}
          >
            <span
              style={{
                width: '34px',
                flexShrink: 0,
                userSelect: 'none',
                textAlign: 'right',
                paddingRight: '10px',
                color: 'var(--text-faint)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {line.index + 1}
            </span>
            <span>{line.text.length > 0 ? line.text : ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
