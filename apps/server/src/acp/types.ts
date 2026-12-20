import type { CampaignSnapshot, PiAgentProfile, ToolTraceStep } from '../types';

export type AcpParticipantKind = 'kp' | 'ai_pl' | 'puppet';

export interface AcpCommandConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  model?: string;
  modeId?: string;
  authMethodId?: string;
  timeoutMs?: number;
}

export interface AcpDiscoveredOption {
  value: string;
  name: string;
  description?: string;
}

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string;
}

export interface AcpAgentInfo {
  name: string;
  title?: string;
  version?: string;
}

export interface AcpMcpCapabilities {
  http?: boolean;
  sse?: boolean;
  [key: string]: unknown;
}

export interface AcpPromptCapabilities {
  embeddedContext?: boolean;
  image?: boolean;
  audio?: boolean;
  [key: string]: unknown;
}

export interface AcpSessionCapabilities {
  close?: boolean | Record<string, unknown>;
  list?: boolean | Record<string, unknown>;
  resume?: boolean | Record<string, unknown>;
  fork?: boolean | Record<string, unknown>;
  [key: string]: unknown;
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  mcpCapabilities?: AcpMcpCapabilities;
  promptCapabilities?: AcpPromptCapabilities;
  sessionCapabilities?: AcpSessionCapabilities;
  [key: string]: unknown;
}

export interface AcpProbeResult {
  ok: boolean;
  command: string;
  args: string[];
  agentInfo?: AcpAgentInfo;
  capabilities?: Record<string, unknown>;
  models: AcpDiscoveredOption[];
  currentModel?: string;
  modes: AcpDiscoveredOption[];
  currentMode?: string;
  authMethods?: AcpAuthMethod[];
  latencyMs: number;
  error?: string;
}

export interface AcpPresetInfo {
  id: string;
  label: string;
  command: string;
  args: string[];
  available: boolean;
  resolvedPath?: string;
}

export interface AcpParticipantContext {
  projectId: string;
  projectDir: string;
  participantKind: AcpParticipantKind;
  participantId: string;
  participantName: string;
  agentProfile?: PiAgentProfile;
  campaignLoader: () => CampaignSnapshot;
  bashEnabled?: boolean;
}

export interface TrpgMcpToolContentBlock {
  type: 'text';
  text: string;
}

export interface TrpgMcpToolResult {
  content: TrpgMcpToolContentBlock[];
  isError?: boolean;
}

export interface TrpgMcpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<TrpgMcpToolResult>;
}

export interface AcpConfigOptionValue {
  value: string;
  name?: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  description?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: AcpConfigOptionValue[];
}

export interface AcpInitializeResult {
  protocolVersion?: number;
  agentInfo?: AcpAgentInfo;
  agentCapabilities?: AcpAgentCapabilities;
  authMethods?: AcpAuthMethod[];
  [key: string]: unknown;
}

export interface AcpSessionNewResult {
  sessionId: string;
  configOptions?: AcpConfigOption[];
  models?: {
    currentModelId?: string;
    availableModels?: Array<{ modelId: string; name?: string; description?: string }>;
  };
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id: string; name?: string; description?: string }>;
  };
  [key: string]: unknown;
}

export interface AcpMcpHttpServerEntry {
  type: 'http';
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

export interface AcpMcpStdioServerEntry {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

export type AcpMcpServerEntry = AcpMcpHttpServerEntry | AcpMcpStdioServerEntry;

export type AcpPromptContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string };

export interface AcpPromptImageInput {
  mimeType: string;
  dataBase64: string;
}

export type AcpPermissionOptionKind =
  | 'allow_once'
  | 'allow_always'
  | 'reject_once'
  | 'reject_always'
  | string;

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: AcpPermissionOptionKind;
}

export interface AcpToolCallLocation {
  path: string;
  line?: number;
}

export interface AcpToolCallInfo {
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: Record<string, unknown> | unknown;
  rawOutput?: unknown;
  locations?: AcpToolCallLocation[];
  content?: unknown;
  _meta?: Record<string, unknown>;
}

export interface AcpRequestPermissionParams {
  sessionId?: string;
  toolCall?: AcpToolCallInfo;
  options?: AcpPermissionOption[];
}

export type AcpPermissionOutcome =
  | { outcome: 'selected'; optionId: string }
  | { outcome: 'cancelled' };

export interface AcpRequestPermissionResult {
  outcome: AcpPermissionOutcome;
}

export interface AcpFsReadTextFileParams {
  sessionId?: string;
  path: string;
  line?: number;
  limit?: number;
}

export interface AcpFsWriteTextFileParams {
  sessionId?: string;
  path: string;
  content: string;
}

export interface AcpToolUpdateEvent {
  eventType: 'tool_call' | 'tool_call_update';
  toolCallId: string;
  title: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  content?: unknown;
}

export interface AcpRunPromptParams {
  ctx: AcpParticipantContext;
  config: AcpCommandConfig;
  mcpUrlBase: string;
  tools: TrpgMcpToolDefinition[];
  promptText: string;
  images?: AcpPromptImageInput[];
  onTextDelta?: (delta: string, fullText: string) => void;
  onThoughtDelta?: (delta: string, fullText: string) => void;
  onToolTrace?: (step: ToolTraceStep) => void;
  onToolEvent?: (event: AcpToolUpdateEvent) => void;
  onHostFileWritten?: (absPath: string) => void;
  abortSignal?: AbortSignal;
}

export interface AcpRunPromptResult {
  text: string;
  thoughts: string;
  toolTrace: ToolTraceStep[];
  stopReason: string;
  sessionId: string;
}

export type AcpErrorCode =
  | 'SPAWN_FAILED'
  | 'TIMEOUT'
  | 'CLOSED'
  | 'RPC_ERROR'
  | 'PROTOCOL_ERROR'
  | 'CANCELLED'
  | 'PERMISSION_DENIED';

export class AcpError extends Error {
  readonly code: AcpErrorCode;
  readonly rpcCode?: number;
  readonly data?: unknown;

  constructor(code: AcpErrorCode, message: string, rpcCode?: number, data?: unknown) {
    super(message);
    this.name = 'AcpError';
    this.code = code;
    this.rpcCode = rpcCode;
    this.data = data;
  }
}
