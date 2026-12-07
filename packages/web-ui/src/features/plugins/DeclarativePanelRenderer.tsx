import type { PluginPanelMetricTone, PluginPanelSnapshot, PluginPanelTableCell } from '@wmc/shared';
import { useEffect, useState } from 'react';
import {
  Button,
  Input,
  type KpiAccent,
  type KpiItem,
  KpiStrip,
  SegmentedControl,
  Switch,
} from '../../components/ui';
import { formatDateTime } from '../shared/format';

export interface DeclarativePanelRendererProps {
  readonly snapshot: PluginPanelSnapshot;
  readonly busyKey: string | null;
  readonly onControlChange: (key: string, value: unknown) => void;
  readonly onAction: (actionId: string) => void;
}

function mapMetricToneToKpiAccent(tone: PluginPanelMetricTone | undefined): KpiAccent {
  switch (tone) {
    case 'success':
      return 'emerald';
    case 'warning':
      return 'warning';
    case 'danger':
      return 'danger';
    default:
      return 'default';
  }
}

function formatTableCell(cell: PluginPanelTableCell | undefined): string {
  if (cell === undefined || cell === null) {
    return '—';
  }
  if (typeof cell === 'boolean') {
    return cell ? '是' : '否';
  }
  if (typeof cell === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(cell)) {
    return formatDateTime(cell);
  }
  return String(cell);
}

export function DeclarativePanelRenderer({
  snapshot,
  busyKey,
  onControlChange,
  onAction,
}: DeclarativePanelRendererProps) {
  const [textDrafts, setTextDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    const initial: Record<string, string> = {};
    for (const control of snapshot.controls) {
      if (control.type === 'text') {
        initial[control.key] = control.value;
      }
    }
    setTextDrafts(initial);
  }, [snapshot.controls]);

  const kpiItems: KpiItem[] = snapshot.metrics.map((metric) => ({
    label: metric.label,
    value: metric.value,
    accent: mapMetricToneToKpiAccent(metric.tone),
    subtext: metric.subtext,
  }));

  const table = snapshot.table;

  return (
    <div className="flex flex-col gap-3.5">
      {kpiItems.length > 0 ? <KpiStrip items={kpiItems} /> : null}

      {snapshot.controls.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 md:grid-cols-2">
          {snapshot.controls.map((control) => {
            const isBusy = busyKey === `control:${control.key}`;

            if (control.type === 'toggle') {
              return (
                <div
                  key={control.key}
                  className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                >
                  <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                    {control.label}
                  </span>
                  <Switch
                    checked={control.value}
                    disabled={control.disabled}
                    loading={isBusy}
                    onChange={(checked) => onControlChange(control.key, checked)}
                    ariaLabel={control.label}
                  />
                </div>
              );
            }

            if (control.type === 'segmented') {
              return (
                <div
                  key={control.key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                >
                  <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                    {control.label}
                  </span>
                  <SegmentedControl
                    options={control.options}
                    value={control.value}
                    disabled={control.disabled || isBusy}
                    onChange={(nextVal) => onControlChange(control.key, nextVal)}
                    ariaLabel={control.label}
                  />
                </div>
              );
            }

            const draft = textDrafts[control.key] ?? control.value;
            const changed = draft !== control.value;

            return (
              <div
                key={control.key}
                className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 md:col-span-2"
              >
                <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                  {control.label}
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    value={draft}
                    disabled={control.disabled || isBusy}
                    placeholder={control.placeholder}
                    aria-label={control.label}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setTextDrafts((prev) => ({ ...prev, [control.key]: nextValue }));
                    }}
                    wrapperClassName="flex-1"
                    className="font-mono"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={control.disabled || !changed}
                    loading={isBusy}
                    onClick={() => onControlChange(control.key, draft.trim())}
                  >
                    应用
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {snapshot.actions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {snapshot.actions.map((action) => (
            <Button
              key={action.id}
              variant={action.variant ?? 'secondary'}
              size="sm"
              disabled={action.disabled}
              loading={busyKey === `action:${action.id}`}
              onClick={() => onAction(action.id)}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}

      {table !== undefined && table.columns.length > 0 ? (
        <div className="overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-default)]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[11px] leading-[16px] font-medium text-[var(--text-muted)]">
                  {table.columns.map((col) => (
                    <th key={col.key} className="px-2.5 py-2 font-medium whitespace-nowrap">
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] text-[12px] leading-[18px]">
                {table.rows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={table.columns.length}
                      className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]"
                    >
                      暂无数据
                    </td>
                  </tr>
                ) : (
                  table.rows.map((row, rowIndex) => {
                    const rowKeyCandidate =
                      row.sessionId ?? row.id ?? row.key ?? row.name ?? `row-${rowIndex}`;
                    return (
                      <tr
                        key={String(rowKeyCandidate)}
                        className="h-[36px] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                      >
                        {table.columns.map((col) => {
                          const text = formatTableCell(row[col.key]);
                          return (
                            <td
                              key={col.key}
                              className={`max-w-[136px] truncate px-2.5 py-1.5 whitespace-nowrap ${
                                col.mono
                                  ? 'font-mono text-[var(--text-primary)] tabular-nums'
                                  : 'text-[var(--text-secondary)]'
                              }`}
                              title={text}
                            >
                              {text}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}
