import {
  AGENT_SKILL_NAME,
  type MountedSubSkill,
  type SkillStatusResponse,
  type SkillTargetId,
  WEB_MCP_CODER_SKILL_MD,
} from '@wmc/shared';
import { Check, Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button, CopyButton, StatusDot, type StatusDotTone } from '../../components/ui';

export interface AgentSkillCardProps {
  readonly skillStatus: SkillStatusResponse | null;
  readonly rawSkillUrl: string;
  readonly installing: boolean;
  readonly actionError: string | null;
  readonly onInstall: (targets: readonly SkillTargetId[]) => void;
}

function isWindowsBrowser(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent);
}

function buildOneLineInstallCommand(
  rawSkillUrl: string,
  subSkills: readonly MountedSubSkill[],
): string {
  const apiSkillBase = rawSkillUrl.replace(/\/raw$/u, '');
  const relMainPath = `.agents/skills/${AGENT_SKILL_NAME}/SKILL.md`;

  if (isWindowsBrowser()) {
    const winDir = `.agents\\skills\\${AGENT_SKILL_NAME}`;
    const winRefsDir = `${winDir}\\references`;
    const targetDir = subSkills.length > 0 ? winRefsDir : winDir;
    const parts = [
      `New-Item -ItemType Directory -Force "${targetDir}" | Out-Null`,
      `irm "${rawSkillUrl}" -OutFile "${winDir}\\SKILL.md"`,
      ...subSkills.map(
        (sub) =>
          `irm "${apiSkillBase}/references/${encodeURIComponent(sub.id)}" -OutFile "${winRefsDir}\\${sub.id}.md"`,
      ),
    ];
    return parts.join('; ');
  }

  const parts = [
    `curl -fsSL "${rawSkillUrl}" --create-dirs -o "${relMainPath}"`,
    ...subSkills.map(
      (sub) =>
        `curl -fsSL "${apiSkillBase}/references/${encodeURIComponent(sub.id)}" --create-dirs -o ".agents/skills/${AGENT_SKILL_NAME}/${sub.relPath}"`,
    ),
  ];
  return parts.join(' && ');
}

function resolveOverallBadge(status: SkillStatusResponse | null): {
  readonly tone: StatusDotTone;
  readonly label: string;
} {
  if (status === null) {
    return { tone: 'neutral', label: '未检测' };
  }
  const detectedTargets = status.targets.filter((item) => item.detected);
  if (detectedTargets.some((item) => item.needsUpdate)) {
    return { tone: 'warning', label: '可更新' };
  }
  if (detectedTargets.some((item) => item.installed)) {
    return { tone: 'success', label: '已安装' };
  }
  return { tone: 'neutral', label: '未安装' };
}

export function AgentSkillCard({
  skillStatus,
  rawSkillUrl,
  installing,
  actionError,
  onInstall,
}: AgentSkillCardProps) {
  const [selectedIds, setSelectedIds] = useState<readonly SkillTargetId[]>(['agents']);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [activePreviewId, setActivePreviewId] = useState<string>('main');

  const detectedTargets = useMemo(
    () => (skillStatus?.targets ?? []).filter((item) => item.detected),
    [skillStatus],
  );
  const subSkills = useMemo(() => skillStatus?.subSkills ?? [], [skillStatus]);

  useEffect(() => {
    if (detectedTargets.length === 0) {
      return;
    }
    setSelectedIds((prev) => {
      const validPrev = prev.filter((id) => detectedTargets.some((target) => target.id === id));
      if (validPrev.length > 0) {
        return validPrev;
      }
      const alreadyInstalled = detectedTargets
        .filter((item) => item.installed || item.needsUpdate)
        .map((item) => item.id);
      return alreadyInstalled.length > 0 ? alreadyInstalled : ['agents'];
    });
  }, [detectedTargets]);

  useEffect(() => {
    if (activePreviewId !== 'main' && !subSkills.some((item) => item.id === activePreviewId)) {
      setActivePreviewId('main');
    }
  }, [activePreviewId, subSkills]);

  const toggleTarget = (id: SkillTargetId) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) {
        if (prev.length === 1) {
          return prev;
        }
        return prev.filter((item) => item !== id);
      }
      return [...prev, id];
    });
  };

  const skillText = skillStatus?.content ?? WEB_MCP_CODER_SKILL_MD;
  const activeSubSkill = subSkills.find((item) => item.id === activePreviewId) ?? null;
  const previewText = activeSubSkill !== null ? activeSubSkill.content : skillText;
  const installCommand = useMemo(
    () => buildOneLineInstallCommand(rawSkillUrl, subSkills),
    [rawSkillUrl, subSkills],
  );
  const badge = useMemo(() => resolveOverallBadge(skillStatus), [skillStatus]);

  const selectedTargets = detectedTargets.filter((item) => selectedIds.includes(item.id));
  const hasUpdate = selectedTargets.some((item) => item.needsUpdate);
  const allSelectedInstalled =
    selectedTargets.length > 0 && selectedTargets.every((item) => item.installed);
  const installButtonLabel = hasUpdate
    ? '一键更新 Skill'
    : allSelectedInstalled
      ? '重新安装 Skill'
      : '一键安装到本机';

  return (
    <section className="wmc-card overflow-hidden" aria-label="主 AI 技能 (SKILL.md)">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            主 AI 技能 (SKILL.md)
          </span>
          <StatusDot tone={badge.tone} label={badge.label} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={skillText} label="复制 SKILL.md" />
          <CopyButton text={installCommand} label="复制项目安装命令" />
          <Button
            variant="primary"
            size="sm"
            loading={installing}
            disabled={skillStatus === null || selectedIds.length === 0}
            icon={<Download size={12} aria-hidden="true" />}
            onClick={() => onInstall(selectedIds)}
          >
            {installButtonLabel}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3 p-4">
        {actionError !== null ? (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)] break-words"
          >
            {actionError}
          </div>
        ) : null}

        {detectedTargets.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            {detectedTargets.map((target) => {
              const checked = selectedIds.includes(target.id);
              const stateText = target.installed
                ? '已安装'
                : target.needsUpdate
                  ? '待更新'
                  : '未安装';
              return (
                <button
                  key={target.id}
                  type="button"
                  onClick={() => toggleTarget(target.id)}
                  title={target.path}
                  aria-pressed={checked}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 text-[12px] leading-[18px] transition-[background-color,border-color,color] duration-[var(--duration-fast)] ease-[var(--ease-standard)] ${
                    checked
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span
                    className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                      checked
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                        : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
                    }`}
                  >
                    {checked ? <Check size={10} aria-hidden="true" /> : null}
                  </span>
                  <span className="font-medium">{target.label}</span>
                  <span className="text-[11px] text-[var(--text-muted)]">· {stateText}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {subSkills.length > 0 ? (
          <div className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              已挂载插件子 Skill ({subSkills.length})
            </span>
            <div className="flex flex-col gap-1.5">
              {subSkills.map((sub) => (
                <div
                  key={sub.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-[12px]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 font-mono text-[11px] text-[var(--accent-primary)]">
                      {sub.relPath}
                    </span>
                    <span className="truncate text-[var(--text-secondary)]" title={sub.summary}>
                      {sub.title}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setActivePreviewId(sub.id);
                        setPreviewExpanded(true);
                      }}
                      className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      查看
                    </button>
                    <CopyButton text={sub.content} title={`复制 ${sub.relPath}`} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <pre className="m-0 overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[12px] leading-[18px] text-[var(--text-primary)]">
          {installCommand}
        </pre>

        <div className="flex items-center justify-between gap-2">
          {selectedTargets[0] !== undefined ? (
            <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <span className="truncate font-mono" title={selectedTargets[0].path}>
                {selectedTargets[0].path}
              </span>
              <CopyButton text={selectedTargets[0].path} title="复制安装路径" />
            </div>
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={() => setPreviewExpanded((prev) => !prev)}
            className="shrink-0 text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            {previewExpanded ? '收起预览' : '展开 SKILL.md'}
          </button>
        </div>

        {previewExpanded ? (
          <div className="flex flex-col gap-2">
            {subSkills.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActivePreviewId('main')}
                  className={`rounded-[var(--radius-xs)] border px-2 py-0.5 font-mono text-[11px] ${
                    activePreviewId === 'main'
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  SKILL.md
                </button>
                {subSkills.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setActivePreviewId(sub.id)}
                    className={`rounded-[var(--radius-xs)] border px-2 py-0.5 font-mono text-[11px] ${
                      activePreviewId === sub.id
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {sub.relPath}
                  </button>
                ))}
              </div>
            ) : null}
            <pre className="m-0 max-h-[300px] overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 font-mono text-[12px] leading-[18px] text-[var(--text-secondary)] whitespace-pre-wrap">
              {previewText}
            </pre>
          </div>
        ) : null}
      </div>
    </section>
  );
}
