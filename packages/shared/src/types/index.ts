import type { z } from 'zod';
import type {
  ActivityLogEntrySchema,
  ActivityLogFilterSchema,
  AppConfigSchema,
  BoardActorSchema,
  BoardMessageKindSchema,
  BoardMessageSchema,
  BoardPathLockSchema,
  BoardSnapshotSchema,
  BoardStallReportSchema,
  BoardStatusSchema,
  BoardSummarySchema,
  BoardTaskSchema,
  BoardTaskStatusSchema,
  ClaimBoardTaskInputSchema,
  CreateActivityLogInputSchema,
  CreateBoardInputSchema,
  CreateProjectInputSchema,
  DaemonRuntimeInfoSchema,
  DaemonWsEventSchema,
  InstallSkillInputSchema,
  InstallSkillResponseSchema,
  LoggingConfigSchema,
  MountedSubSkillSchema,
  OverviewHourlyBucketSchema,
  OverviewProjectBreakdownSchema,
  OverviewStatsSchema,
  OverviewTimeRangeSchema,
  OverviewToolRankingSchema,
  PermissionScopeSchema,
  PluginPanelActionSchema,
  PluginPanelActionVariantSchema,
  PluginPanelControlSchema,
  PluginPanelMetricSchema,
  PluginPanelMetricToneSchema,
  PluginPanelSegmentedControlSchema,
  PluginPanelSegmentedOptionSchema,
  PluginPanelSnapshotSchema,
  PluginPanelTableCellSchema,
  PluginPanelTableColumnSchema,
  PluginPanelTableSchema,
  PluginPanelTextControlSchema,
  PluginPanelToggleControlSchema,
  PluginStateEntrySchema,
  PluginSummarySchema,
  PostBoardMessageInputSchema,
  ProjectAliasSchema,
  ProjectConfigSchema,
  ProjectPermissionsSchema,
  PublicAuthConfigSchema,
  ReadBoardMessagesQuerySchema,
  RecordReviewRejectionInputSchema,
  SkillStatusResponseSchema,
  SkillTargetIdSchema,
  SkillTargetInfoSchema,
  SubagentAttachInputSchema,
  SubagentAttachResultSchema,
  SubagentConfigSchema,
  SubagentConversationMessageSchema,
  SubagentExecutionModeSchema,
  SubagentInspectInputSchema,
  SubagentInspectResultSchema,
  SubagentMessageRoleSchema,
  SubagentModelPreferenceSchema,
  SubagentPollResultSchema,
  SubagentProviderStatusSchema,
  SubagentRunInputSchema,
  SubagentRunResultSchema,
  SubagentSessionSchema,
  SubagentSessionStatusSchema,
  SubagentToolChangeSchema,
  SubagentWindowModeSchema,
  ToolCallStatusSchema,
  ToolSourceSchema,
  TunnelConfigSchema,
  TunnelModeSchema,
  TunnelProtocolSchema,
  TunnelRuntimeStatusSchema,
  TunnelStateSchema,
  UpdateBoardTaskInputSchema,
  UpdateProjectInputSchema,
  UpsertBoardTaskInputSchema,
} from '../schemas/index.js';

export type PermissionScope = z.infer<typeof PermissionScopeSchema>;
export type ProjectPermissions = z.infer<typeof ProjectPermissionsSchema>;
export type ProjectAlias = z.infer<typeof ProjectAliasSchema>;
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;
export type CreateProjectInput = z.infer<typeof CreateProjectInputSchema>;
export type UpdateProjectInput = z.infer<typeof UpdateProjectInputSchema>;

export type TunnelMode = z.infer<typeof TunnelModeSchema>;
export type TunnelProtocol = z.infer<typeof TunnelProtocolSchema>;
export type TunnelState = z.infer<typeof TunnelStateSchema>;
export type TunnelConfig = z.infer<typeof TunnelConfigSchema>;
export type TunnelRuntimeStatus = z.infer<typeof TunnelRuntimeStatusSchema>;

export type PublicAuthConfig = z.infer<typeof PublicAuthConfigSchema>;

export type ToolSource = z.infer<typeof ToolSourceSchema>;
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;
export type ActivityLogEntry = z.infer<typeof ActivityLogEntrySchema>;
export type CreateActivityLogInput = z.infer<typeof CreateActivityLogInputSchema>;
export type ActivityLogFilter = z.infer<typeof ActivityLogFilterSchema>;
export type OverviewTimeRange = z.infer<typeof OverviewTimeRangeSchema>;
export type OverviewHourlyBucket = z.infer<typeof OverviewHourlyBucketSchema>;
export type OverviewProjectBreakdown = z.infer<typeof OverviewProjectBreakdownSchema>;
export type OverviewToolRanking = z.infer<typeof OverviewToolRankingSchema>;
export type OverviewStats = z.infer<typeof OverviewStatsSchema>;

export type SubagentWindowMode = z.infer<typeof SubagentWindowModeSchema>;
export type SubagentExecutionMode = z.infer<typeof SubagentExecutionModeSchema>;
export type SubagentModelPreference = z.infer<typeof SubagentModelPreferenceSchema>;
export type SubagentSessionStatus = z.infer<typeof SubagentSessionStatusSchema>;
export type SubagentProviderStatus = z.infer<typeof SubagentProviderStatusSchema>;
export type SubagentSession = z.infer<typeof SubagentSessionSchema>;
export type SubagentConfig = z.infer<typeof SubagentConfigSchema>;
export type SubagentRunInput = z.infer<typeof SubagentRunInputSchema>;
export type SubagentToolChange = z.infer<typeof SubagentToolChangeSchema>;
export type SubagentRunResult = z.infer<typeof SubagentRunResultSchema>;
export type SubagentPollResult = z.infer<typeof SubagentPollResultSchema>;
export type SubagentMessageRole = z.infer<typeof SubagentMessageRoleSchema>;
export type SubagentConversationMessage = z.infer<typeof SubagentConversationMessageSchema>;
export type SubagentAttachInput = z.infer<typeof SubagentAttachInputSchema>;
export type SubagentAttachResult = z.infer<typeof SubagentAttachResultSchema>;
export type SubagentInspectInput = z.infer<typeof SubagentInspectInputSchema>;
export type SubagentInspectResult = z.infer<typeof SubagentInspectResultSchema>;

export type PluginPanelMetricTone = z.infer<typeof PluginPanelMetricToneSchema>;
export type PluginPanelMetric = z.infer<typeof PluginPanelMetricSchema>;
export type PluginPanelToggleControl = z.infer<typeof PluginPanelToggleControlSchema>;
export type PluginPanelSegmentedOption = z.infer<typeof PluginPanelSegmentedOptionSchema>;
export type PluginPanelSegmentedControl = z.infer<typeof PluginPanelSegmentedControlSchema>;
export type PluginPanelTextControl = z.infer<typeof PluginPanelTextControlSchema>;
export type PluginPanelControl = z.infer<typeof PluginPanelControlSchema>;
export type PluginPanelActionVariant = z.infer<typeof PluginPanelActionVariantSchema>;
export type PluginPanelAction = z.infer<typeof PluginPanelActionSchema>;
export type PluginPanelTableColumn = z.infer<typeof PluginPanelTableColumnSchema>;
export type PluginPanelTableCell = z.infer<typeof PluginPanelTableCellSchema>;
export type PluginPanelTable = z.infer<typeof PluginPanelTableSchema>;
export type PluginPanelSnapshot = z.infer<typeof PluginPanelSnapshotSchema>;
export type PluginSummary = z.infer<typeof PluginSummarySchema>;

export type LoggingConfig = z.infer<typeof LoggingConfigSchema>;
export type PluginStateEntry = z.infer<typeof PluginStateEntrySchema>;
export type AppConfig = z.infer<typeof AppConfigSchema>;

export type DaemonRuntimeInfo = z.infer<typeof DaemonRuntimeInfoSchema>;
export type DaemonWsEvent = z.infer<typeof DaemonWsEventSchema>;

export type SkillTargetId = z.infer<typeof SkillTargetIdSchema>;
export type MountedSubSkill = z.infer<typeof MountedSubSkillSchema>;
export type SkillTargetInfo = z.infer<typeof SkillTargetInfoSchema>;
export type SkillStatusResponse = z.infer<typeof SkillStatusResponseSchema>;
export type InstallSkillInput = z.infer<typeof InstallSkillInputSchema>;
export type InstallSkillResponse = z.infer<typeof InstallSkillResponseSchema>;

export type BoardStatus = z.infer<typeof BoardStatusSchema>;
export type BoardTaskStatus = z.infer<typeof BoardTaskStatusSchema>;
export type BoardMessageKind = z.infer<typeof BoardMessageKindSchema>;
export type BoardActor = z.infer<typeof BoardActorSchema>;
export type BoardSummary = z.infer<typeof BoardSummarySchema>;
export type BoardTask = z.infer<typeof BoardTaskSchema>;
export type BoardMessage = z.infer<typeof BoardMessageSchema>;
export type BoardPathLock = z.infer<typeof BoardPathLockSchema>;
export type BoardStallReport = z.infer<typeof BoardStallReportSchema>;
export type BoardSnapshot = z.infer<typeof BoardSnapshotSchema>;
export type CreateBoardInput = z.infer<typeof CreateBoardInputSchema>;
export type UpsertBoardTaskInput = z.infer<typeof UpsertBoardTaskInputSchema>;
export type ClaimBoardTaskInput = z.infer<typeof ClaimBoardTaskInputSchema>;
export type UpdateBoardTaskInput = z.infer<typeof UpdateBoardTaskInputSchema>;
export type RecordReviewRejectionInput = z.infer<typeof RecordReviewRejectionInputSchema>;
export type PostBoardMessageInput = z.infer<typeof PostBoardMessageInputSchema>;
export type ReadBoardMessagesQuery = z.infer<typeof ReadBoardMessagesQuerySchema>;
