import type { ActivityLogEntry, ActivityLogFilter, ProjectConfig, ToolSource } from '@wmc/shared';
import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WebUiApiClient } from '../../api';
import {
  Button,
  Input,
  SegmentedControl,
  Select,
  TableSkeleton,
  useToast,
} from '../../components/ui';
import { extractErrorMessage } from '../shared/format';
import { LogDetailDrawer } from './LogDetailDrawer';
import { LogsTable } from './LogsTable';

export interface LogsPageProps {
  readonly api: WebUiApiClient;
  readonly projects: readonly ProjectConfig[];
  readonly refreshSignal: number;
}

type LogStatusFilter = 'all' | 'success' | 'intercepted' | 'error';

const PAGE_SIZE = 50;

const STATUS_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'success', label: '成功' },
  { value: 'intercepted', label: '拦截' },
  { value: 'error', label: '失败' },
] as const;

const SOURCE_OPTIONS = [
  { value: '', label: '全部来源' },
  { value: 'remote-coding-mcp', label: '远端编程' },
  { value: 'local-control-mcp', label: '本地主控' },
  { value: 'subagent', label: '子代理' },
  { value: 'cli', label: 'CLI' },
] as const;

const KNOWN_TOOL_NAMES = [
  'list_projects',
  'list_directory',
  'read_file',
  'search_files',
  'git_status_diff',
  'write_file',
  'edit_file',
  'move_path',
  'delete_path',
  'run_command',
  'subagent_run',
  'subagent_list_sessions',
  'subagent_close_session',
  'wmc_list_enabled_projects',
] as const;

function isToolSource(value: string): value is ToolSource {
  return (
    value === 'remote-coding-mcp' ||
    value === 'local-control-mcp' ||
    value === 'cli' ||
    value === 'subagent'
  );
}

export function LogsPage({ api, projects, refreshSignal }: LogsPageProps) {
  const { showToast } = useToast();
  const [statusFilter, setStatusFilter] = useState<LogStatusFilter>('all');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [toolFilter, setToolFilter] = useState<string>('');
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(0);

  const [items, setItems] = useState<ActivityLogEntry[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<ActivityLogEntry | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const hasLoadedRef = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(0);
    }, 200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchInput]);

  const handleStatusChange = useCallback((next: LogStatusFilter) => {
    setStatusFilter(next);
    setPage(0);
  }, []);

  const handleProjectChange = useCallback((next: string) => {
    setProjectFilter(next);
    setPage(0);
  }, []);

  const handleToolChange = useCallback((next: string) => {
    setToolFilter(next);
    setPage(0);
  }, []);

  const handleSourceChange = useCallback((next: string) => {
    setSourceFilter(next);
    setPage(0);
  }, []);

  const buildBaseFilter = useCallback((): ActivityLogFilter => {
    const filter: ActivityLogFilter = {};
    if (projectFilter.length > 0) {
      filter.projectAlias = projectFilter;
    }
    if (toolFilter.length > 0) {
      filter.toolName = toolFilter;
    }
    if (isToolSource(sourceFilter)) {
      filter.source = sourceFilter;
    }
    if (debouncedSearch.length > 0) {
      filter.search = debouncedSearch;
    }
    return filter;
  }, [projectFilter, toolFilter, sourceFilter, debouncedSearch]);

  const loadLogs = useCallback(
    async (silent: boolean) => {
      if (!silent && !hasLoadedRef.current) {
        setInitialLoading(true);
      }
      try {
        const baseFilter = buildBaseFilter();
        if (statusFilter === 'intercepted') {
          const fetchLimit = (page + 1) * PAGE_SIZE;
          const [deniedRes, oobRes] = await Promise.all([
            api.queryLogs({ ...baseFilter, status: 'denied', limit: fetchLimit, offset: 0 }),
            api.queryLogs({
              ...baseFilter,
              status: 'out_of_bounds',
              limit: fetchLimit,
              offset: 0,
            }),
          ]);
          const merged = [...deniedRes.items, ...oobRes.items].sort((a, b) =>
            b.timestamp.localeCompare(a.timestamp),
          );
          setItems(merged.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE));
          setTotal(deniedRes.total + oobRes.total);
        } else {
          const queryFilter: ActivityLogFilter = {
            ...baseFilter,
            limit: PAGE_SIZE,
            offset: page * PAGE_SIZE,
          };
          if (statusFilter === 'success' || statusFilter === 'error') {
            queryFilter.status = statusFilter;
          }
          const result = await api.queryLogs(queryFilter);
          setItems(result.items);
          setTotal(result.total);
        }
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(extractErrorMessage(err, '加载调用日志失败'));
      } finally {
        setInitialLoading(false);
      }
    },
    [api, buildBaseFilter, statusFilter, page],
  );

  useEffect(() => {
    void loadLogs(hasLoadedRef.current || refreshSignal > 0);
  }, [loadLogs, refreshSignal]);

  const handleClearLogs = useCallback(async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setClearing(true);
    try {
      const deleted = await api.clearLogs();
      setConfirmClear(false);
      setSelectedEntry(null);
      setPage(0);
      showToast(`已清空 ${deleted} 条日志`, 'success');
      await loadLogs(true);
    } catch (err) {
      showToast(extractErrorMessage(err, '清空日志失败'), 'error');
    } finally {
      setClearing(false);
    }
  }, [api, confirmClear, loadLogs, showToast]);

  const projectOptions = useMemo(
    () => [
      { value: '', label: '全部项目' },
      ...projects.map((p) => ({ value: p.alias, label: p.alias })),
    ],
    [projects],
  );

  const toolOptions = useMemo(() => {
    const names = new Set<string>(KNOWN_TOOL_NAMES);
    for (const item of items) {
      names.add(item.toolName);
    }
    return [
      { value: '', label: '全部工具' },
      ...[...names].sort().map((name) => ({ value: name, label: name })),
    ];
  }, [items]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            options={STATUS_OPTIONS}
            value={statusFilter}
            onChange={handleStatusChange}
            ariaLabel="按状态筛选日志"
          />
          <Select
            value={projectFilter}
            onChange={handleProjectChange}
            options={projectOptions}
            ariaLabel="按项目筛选日志"
            className="w-[136px]"
          />
          <Select
            value={toolFilter}
            onChange={handleToolChange}
            options={toolOptions}
            ariaLabel="按工具筛选日志"
            className="w-[148px]"
          />
          <Select
            value={sourceFilter}
            onChange={handleSourceChange}
            options={SOURCE_OPTIONS}
            ariaLabel="按来源筛选日志"
            className="w-[116px]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="搜索路径、命令、工具..."
            aria-label="搜索调用日志"
            wrapperClassName="w-[220px]"
          />
          {confirmClear ? (
            <div className="flex items-center gap-1.5">
              <Button
                variant="danger"
                size="sm"
                loading={clearing}
                onClick={() => void handleClearLogs()}
              >
                确认清空
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
            </div>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              disabled={total === 0}
              icon={<Trash2 size={13} aria-hidden="true" />}
              onClick={() => void handleClearLogs()}
              className="text-[var(--status-danger)] hover:border-[var(--status-danger)]"
            >
              清空日志
            </Button>
          )}
        </div>
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3.5 py-2 text-[12px] text-[var(--status-danger)]"
        >
          <span className="truncate">{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void loadLogs(false)}>
            重试
          </Button>
        </div>
      ) : null}

      {initialLoading && items.length === 0 ? (
        <TableSkeleton rows={8} cols={6} />
      ) : (
        <LogsTable
          items={items}
          total={total}
          page={page}
          pageSize={PAGE_SIZE}
          selectedId={selectedEntry?.id ?? null}
          onSelect={setSelectedEntry}
          onPageChange={setPage}
        />
      )}

      <LogDetailDrawer entry={selectedEntry} onClose={() => setSelectedEntry(null)} />
    </div>
  );
}
