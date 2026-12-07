import { z } from 'zod';

export const PluginPanelMetricToneSchema = z.enum(['default', 'success', 'warning', 'danger']);

export const PluginPanelMetricSchema = z.object({
  label: z.string().min(1),
  value: z.string(),
  tone: PluginPanelMetricToneSchema.optional(),
  subtext: z.string().optional(),
});

export const PluginPanelToggleControlSchema = z.object({
  type: z.literal('toggle'),
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.boolean(),
  disabled: z.boolean().optional(),
});

export const PluginPanelSegmentedOptionSchema = z.object({
  value: z.string(),
  label: z.string().min(1),
});

export const PluginPanelSegmentedControlSchema = z.object({
  type: z.literal('segmented'),
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.string(),
  options: z.array(PluginPanelSegmentedOptionSchema).min(1),
  disabled: z.boolean().optional(),
});

export const PluginPanelTextControlSchema = z.object({
  type: z.literal('text'),
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.string(),
  placeholder: z.string().optional(),
  disabled: z.boolean().optional(),
});

export const PluginPanelControlSchema = z.discriminatedUnion('type', [
  PluginPanelToggleControlSchema,
  PluginPanelSegmentedControlSchema,
  PluginPanelTextControlSchema,
]);

export const PluginPanelActionVariantSchema = z.enum(['primary', 'secondary', 'danger']);

export const PluginPanelActionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  variant: PluginPanelActionVariantSchema.optional(),
  disabled: z.boolean().optional(),
});

export const PluginPanelTableColumnSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  mono: z.boolean().optional(),
});

export const PluginPanelTableCellSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const PluginPanelTableSchema = z.object({
  columns: z.array(PluginPanelTableColumnSchema),
  rows: z.array(z.record(z.string(), PluginPanelTableCellSchema)),
});

export const PluginPanelSnapshotSchema = z.object({
  pluginId: z.string().min(1),
  metrics: z.array(PluginPanelMetricSchema),
  controls: z.array(PluginPanelControlSchema),
  actions: z.array(PluginPanelActionSchema),
  table: PluginPanelTableSchema.optional(),
});

export const PluginSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string(),
  enabled: z.boolean(),
  mcpTools: z.array(z.string()),
  cliCommands: z.array(z.string()),
  hasPanel: z.boolean(),
});
