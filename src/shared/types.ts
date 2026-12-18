export const APP_VERSION = '1.3.1';

export type TabId =
  | 'dashboard'
  | 'projects'
  | 'tokens'
  | 'vault'
  | 'artifacts'
  | 'trees'
  | 'scheduled'
  | 'config';

export type FolderTreeScopeKind =
  | 'global_gemini'
  | 'global_antigravity'
  | 'global_vault'
  | 'workspace'
  | 'conversation';

export interface FolderTreeRoleBadge {
  label: string;
  tone: 'info' | 'success' | 'warning' | 'virtual';
  description: string;
}

export interface FolderTreeNode {
  name: string;
  fullPath: string;
  kind: 'dir' | 'file' | 'symlink' | 'missing';
  bytes: number;
  itemCount: number;
  symlinkTarget?: string | null;
  antigravityRole?: FolderTreeRoleBadge | null;
  children?: FolderTreeNode[];
  truncated?: boolean;
}

export interface FolderTreeResult {
  scopeKind: FolderTreeScopeKind;
  title: string;
  subtitle: string;
  roots: FolderTreeNode[];
  totalBytes: number;
  totalItems: number;
  maxDepth: number;
}

export type ArchiveMode = 'move_index' | 'copy_only' | 'move_symlink';

export type MoveConversationMode = 'safe_rehome' | 'rebind_sqlite';

export type MigrateSourceMode = 'keep_source' | 'delete_source' | 'leave_junction';

export type BackupFormat = 'zip' | 'tar.gz';

export type CustomDirectoryRole = 'storage' | 'workspace' | 'backups' | 'archive' | 'custom';

export interface CustomDirectoryEntry {
  id: string;
  label: string;
  path: string;
  role: CustomDirectoryRole;
  scanOnDashboard: boolean;
}

export interface CustomDirectoryStatus extends CustomDirectoryEntry {
  exists: boolean;
  bytes: number;
  fileCount: number;
}

export interface DirectoryDefaultsPreset {
  geminiRoot: string;
  vaultRoot: string;
  projectsRoot: string;
  backupRoot: string;
}

export interface ModelPricingRate {
  pattern: string;
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  thinkingPerMillionUsd?: number;
}

export interface PluginConfig {
  geminiRoot?: string;
  vaultRoot: string;
  projectsRoot: string;
  backupRoot: string;
  defaultArchiveMode: ArchiveMode;
  workspaceBookmarks: string[];
  writeArchivedMarkers: boolean;
  customDirectories: CustomDirectoryEntry[];
  tokenRulesBudget?: number;
  tokenCustomizationsBudget?: number;
  modelPricingRates?: ModelPricingRate[];
  pricingSource?: string;
  pricingSyncedAt?: string | null;
  routeBackupsAndExportsToProject?: boolean;
}

export interface UnregisteredProjectFolder {
  name: string;
  fullPath: string;
  fileCount: number;
}

export interface BackupRecord {
  id: string;
  kind: 'conversation' | 'project';
  targetId: string;
  targetName: string;
  format: BackupFormat;
  archivePath: string;
  bytes: number;
  sha256: string;
  includesWorkspace: boolean;
  itemCount: number;
  createdAt: string;
  fileStillExists: boolean;
}

export interface DriveUsage {
  letter: string;
  label: string;
  freeBytes: number;
  totalBytes: number;
}

export interface DirectoryUsage {
  key: string;
  label: string;
  path: string;
  bytes: number;
  itemCount: number;
  exists: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  workspacePaths: string[];
  folderUris: string[];
  conversationCount: number;
  nonGarbageConversationCount?: number;
  garbageStubCount?: number;
  totalBytes: number;
  isVirtual: boolean;
  hasConfigFile?: boolean;
  isSidecar?: boolean;
  scheduledSidecarId?: string;
  scheduledCron?: string;
  scheduledEnabled?: boolean;
  tokenMetrics?: ProjectTokenRollup;
}

export interface DeleteEmptyProjectsResult {
  deleted: Array<{ projectId: string; name: string; deletedFolderPath: string | null }>;
  skippedNonEmptyFolders: Array<{ projectId: string; name: string; folderPath: string }>;
  errors: Array<{ projectId: string; error: string }>;
  cleanedGarbageCount?: number;
}

export interface ConversationEntry {
  id: string;
  source: 'antigravity' | 'antigravity-cli' | 'orphan';
  projectId: string;
  projectName: string;
  workspacePath: string | null;
  title: string;
  preview: string;
  tags: string[];
  archived: boolean;
  pinned: boolean;
  starred: boolean;
  runState: string;
  stepCount: number;
  createdAt: string | null;
  updatedAt: string | null;
  brainPath: string | null;
  brainBytes: number;
  recordingBytes: number;
  dbBytes: number;
  totalBytes: number;
  hasTranscript: boolean;
  artifactCount: number;
  isGhost?: boolean;
  isGarbageStub?: boolean;
  parentConversationId?: string | null;
  parentTitle?: string | null;
  childCount?: number;
  scheduledSidecarId?: string;
  scheduledCron?: string;
  scheduledEnabled?: boolean;
  tokenMetrics?: ConversationTokenRollup;
}

export interface TranscriptSearchMatch {
  conversationId: string;
  conversationTitle: string;
  projectId: string;
  projectName: string;
  stepIndex: number;
  source: string;
  snippet: string;
  filePath: string;
}

export interface ExportConversationResult {
  conversationId: string;
  outputPath: string;
  bytes: number;
  stepCount: number;
  markdown: string;
}

export interface GarbageReport {
  ghostIds: string[];
  protoCacheHits: number;
  deadLocks: string[];
  staleBackups: string[];
  staleBackupBytes: number;
  orphanIds: string[];
  orphanBytes: number;
}

export interface CleanGarbageResult {
  removedGhostIds: string[];
  protoCacheEntriesRemoved: number;
  removedLocks: number;
  removedBackups: number;
  removedOrphans: string[];
  bytesFreed: number;
}

export interface TranscriptStep {
  stepIndex: number;
  source: string;
  type: string;
  status: string;
  createdAt: string | null;
  content: string;
  toolCalls: Array<{ name: string; argsPreview: string }>;
  truncated: boolean;
}

export interface TranscriptPreviewResult {
  conversationId: string;
  transcriptPath: string | null;
  totalLines: number;
  offset: number;
  limit: number;
  steps: TranscriptStep[];
}

export interface VaultSkillItem {
  name: string;
  vaultPath: string;
  hasSkillMd: boolean;
  description: string;
  bytes: number;
  linkedGlobal: boolean;
  linkedWorkspaces: string[];
}

export interface InstalledSkillEntry {
  name: string;
  scope: 'global' | 'workspace';
  scopePath: string;
  fullPath: string;
  kind: 'vault_junction' | 'skillshare_junction' | 'external_junction' | 'local_dir' | 'file';
  targetPath: string | null;
  targetExists: boolean;
  hasSkillMd: boolean;
  protected: boolean;
  protectionReason: string | null;
  bytes: number;
}

export interface VaultSkillsOverview {
  config: PluginConfig;
  vaultExists: boolean;
  vaultDrive: DriveUsage | null;
  vaultSkills: VaultSkillItem[];
  globalSkills: InstalledSkillEntry[];
  workspaceSkills: InstalledSkillEntry[];
  selectedWorkspace: string | null;
}

export type ArtifactCategory = 'plan' | 'script' | 'screenshot' | 'recording' | 'upload' | 'system';

export interface ArtifactItem {
  id: string;
  conversationId: string;
  conversationTitle: string;
  projectId: string;
  projectName: string;
  source: 'antigravity' | 'antigravity-cli';
  category: ArtifactCategory;
  name: string;
  relativePath: string;
  fullPath: string;
  bytes: number;
  modifiedAt: string;
  isSymlink: boolean;
  symlinkTarget: string | null;
  isProtected: boolean;
  runState: string;
  archivedRecordId: string | null;
}

export interface ArchivedManifestRecord {
  id: string;
  conversationId: string;
  projectId: string;
  projectName: string;
  category: ArtifactCategory;
  name: string;
  originalPath: string;
  vaultPath: string;
  bytes: number;
  sha256: string;
  mode: ArchiveMode;
  archivedAt: string;
  restoredAt: string | null;
  sourceStillExists: boolean;
}

export interface StorageOverview {
  generatedAt: string;
  geminiRoot: string;
  config: PluginConfig;
  lsConnected: boolean;
  lsStatusMessage: string;
  drives: DriveUsage[];
  directories: DirectoryUsage[];
  customDirectoryStatuses?: CustomDirectoryStatus[];
  genericDefaults?: DirectoryDefaultsPreset;
  autoDetectedDefaults?: DirectoryDefaultsPreset;
  totalGeminiTrackedBytes: number;
  projectCount: number;
  conversationCount: number;
  archivedManifestCount: number;
  archivedManifestBytes: number;
  vaultSkillsCount: number;
  activeJunctionCount: number;
  backupCount: number;
  backupTotalBytes: number;
  heaviestConversations: ConversationEntry[];
  garbageReport?: GarbageReport;
}

export interface OpenManagerPayload {
  initialTab: TabId;
  selectedProjectId?: string;
  selectedConversationId?: string;
  overview: StorageOverview;
  projects: ProjectSummary[];
  conversations: ConversationEntry[];
  vaultOverview: VaultSkillsOverview;
  artifacts: ArtifactItem[];
  archiveManifest: ArchivedManifestRecord[];
  backups: BackupRecord[];
  unregisteredFolders: UnregisteredProjectFolder[];
  scheduledTasks?: ScheduledTaskEntry[];
  tokenOverview?: TokenMetricsOverview;
}

export interface ScheduledTaskRun {
  timestampIso: string;
  conversationId: string;
  title?: string;
  error?: string;
}

export interface ScheduledTaskEntry {
  sidecarId: string;
  sidecarJsonPath: string;
  displayName: string;
  description: string;
  enabled: boolean;
  restartPolicy: string;
  cronSchedule: string;
  cronExpression: string;
  cronTz: string;
  reuseConversation: boolean;
  prompt: string;
  workspaceUris: string[];
  accessGrants: string[];
  projectId: string | null;
  projectName: string | null;
  projectWorkspacePath: string | null;
  hasLegacyPathMismatch: boolean;
  legacyPathDetails: string[];
  nextExecutionText: string | null;
  lastRunAt: string | null;
  spawnedConversationIds: string[];
  recentRuns: ScheduledTaskRun[];
}

export interface UpdateScheduledTaskInput {
  sidecarId: string;
  displayName?: string;
  description?: string;
  enabled?: boolean;
  cronSchedule?: string;
  reuseConversation?: boolean;
  prompt?: string;
  workspaceUris?: string[];
  accessGrants?: string[];
  projectId?: string | null;
  syncPathsToProject?: boolean;
}

export interface FilePreviewResult {
  path: string;
  name: string;
  ext: string;
  bytes: number;
  modifiedAt: string;
  isBinary: boolean;
  truncated: boolean;
  totalLines: number;
  content: string;
}

export interface ConversationTokenRollup {
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  peakContextTokens: number;
  llmCalls: number;
  compactions: number;
  avgLatencyMs: number;
  primaryModel: string | null;
  estimatedUsd: number;
}

export interface ProjectTokenRollup {
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  peakContextTokens: number;
  llmCalls: number;
  compactions: number;
  estimatedUsd: number;
}

export type CustomizationCategory = 'rules' | 'skills' | 'subagents' | 'mcp';

export interface CustomizationTokenItem {
  id: string;
  category: CustomizationCategory;
  name: string;
  source: 'builtin' | 'plugin' | 'global' | 'workspace';
  pluginId?: string;
  filePath: string;
  bytes: number;
  estimatedTokens: number;
  enabled: boolean;
  truncatedRisk?: boolean;
}

export interface PluginCustomizationSummary {
  pluginId: string;
  enabled: boolean;
  installedFromId?: string;
  version?: string;
  ruleTokens: number;
  skillTokens: number;
  mcpTokens: number;
  totalTokens: number;
  itemCount: number;
}

export interface CustomizationBudgetSnapshot {
  workspacePath: string | null;
  rulesLimit: number;
  otherLimit: number;
  rulesTokens: number;
  skillsTokens: number;
  subagentsTokens: number;
  mcpTokens: number;
  otherTotalTokens: number;
  items: CustomizationTokenItem[];
  plugins: PluginCustomizationSummary[];
  warnings: string[];
}

export interface ContextCurvePoint {
  stepIndex: number;
  promptTokens: number;
  compacted?: boolean;
}

export interface ModelTokenBreakdown {
  model: string;
  llmCalls: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  estimatedUsd: number;
}

export interface ToolUsageMetric {
  name: string;
  calls: number;
  errors: number;
}

export interface ConversationTokenDetail {
  conversationId: string;
  title: string;
  projectId: string;
  projectName: string;
  updatedAt: string | null;
  llmCalls: number;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalGeneratedTokens: number;
  peakContextTokens: number;
  latestContextTokens: number;
  compactions: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  models: Record<string, ModelTokenBreakdown>;
  primaryModel: string | null;
  estimatedUsd: number;
  toolCalls: number;
  toolErrors: number;
  contextCurve: ContextCurvePoint[];
}

export interface TokenMetricsOverview {
  generatedAt: string;
  cacheHits: number;
  cacheMisses: number;
  scanDurationMs: number;
  pricingSource?: string;
  pricingSyncedAt?: string | null;
  rulesBudget: number;
  customizationsBudget: number;
  totalLlmCalls: number;
  totalPromptTokens: number;
  totalOutputTokens: number;
  totalThinkingTokens: number;
  peakContextTokens: number;
  totalCompactions: number;
  avgLatencyMs: number;
  totalToolCalls: number;
  totalToolErrors: number;
  totalEstimatedUsd: number;
  byModel: ModelTokenBreakdown[];
  topTools: ToolUsageMetric[];
  customizationBudget: CustomizationBudgetSnapshot;
  conversations: ConversationTokenDetail[];
}

export interface ProjectArtifactsSyncItem {
  projectId: string;
  projectName: string;
  workspacePath: string;
  artifactsRoot: string;
  junctionsCreated: number;
  junctionsExisting: number;
  staleJunctionsRemoved: number;
  movedBackups: number;
  gitignoreUpdated: boolean;
}

export interface ProjectArtifactsSyncResult {
  syncedProjects: ProjectArtifactsSyncItem[];
  totalJunctionsCreated: number;
  totalMovedBackups: number;
  warnings: string[];
}

export interface PathRewriteRule {
  oldPath: string;
  newPath: string;
}

export interface RepairLinksResult {
  dryRun: boolean;
  rulesApplied: number;
  chatDbsScanned: number;
  chatDbsPatched: number;
  stepBlobsUpdated: number;
  brainFilesUpdated: number;
  transcriptFilesUpdated: number;
  workspaceFilesUpdated: number;
  skillFilesUpdated: number;
  totalReplacements: number;
  backupArchiveDir: string | null;
  excludedConversationIds: string[];
  warnings: string[];
}

export type CopilotTargetPlatform = 'vscode_copilot' | 'm365_copilot';

export type CopilotSourceKind =
  | 'conversation'
  | 'project'
  | 'conversations_bulk'
  | 'backup_archive'
  | 'markdown_export';

export type CopilotDeliveryMode =
  | 'portable_export'
  | 'direct_workspace'
  | 'direct_vscode_storage';

export type CopilotToolCallDetail = 'concise' | 'full' | 'omit';
export type CopilotOutputPackage = 'folder' | 'zip';

export type VsCodeMatchKind =
  | 'exact_match'
  | 'multi_root_match'
  | 'other_workspace'
  | 'global_empty_window';

export interface VsCodeWorkspaceMatch {
  id: string;
  edition: 'stable' | 'insiders' | 'custom';
  matchKind: VsCodeMatchKind;
  storageDir: string;
  chatSessionsDir: string;
  stateDbPath: string;
  workspaceUri: string;
  workspacePath: string;
  workspaceFolderPaths: string[];
  isMultiRoot: boolean;
  isGlobalWindow: boolean;
  hasExistingSessions: boolean;
  existingSessionCount: number;
  sessionFileFormat: 'jsonl' | 'json';
  lastModifiedMs: number;
  vsCodeRunning: boolean;
}

export interface VsCodeDetectionResult {
  matches: VsCodeWorkspaceMatch[];
  exactMatchCount: number;
  totalWorkspaceCount: number;
  vsCodeRunning: boolean;
  vsCodeCliPath: string | null;
  scannedRoots: string[];
}

export interface VsCodeOpenFolderResult {
  launched: boolean;
  cliPath: string | null;
  detection: VsCodeDetectionResult;
  message: string;
}

export interface CopilotMigrationOptions {
  sourceKind: CopilotSourceKind;
  targetPlatform: CopilotTargetPlatform;
  deliveryMode: CopilotDeliveryMode;
  outputPackage?: CopilotOutputPackage;
  targetId?: string;
  conversationIds?: string[];
  sourceFilePath?: string;
  outputDir?: string;
  targetWorkspacePath?: string;
  vsCodeStorageDir?: string;
  vsCodeUserDataDir?: string;
  useGlobalEmptyWindow?: boolean;
  vsCodeSessionFormat?: 'auto' | 'jsonl' | 'json';
  toolCallDetail?: CopilotToolCallDetail;
  includeBrainArtifacts?: boolean;
  includeMedia?: boolean;
  convertCustomizations?: boolean;
  includeArchived?: boolean;
  includeGarbageStubs?: boolean;
  includeSubagents?: boolean;
  includeWorkspaceCopy?: boolean;
  requesterUsername?: string;
  dryRun?: boolean;
}

export interface CopilotMigrationFileAction {
  relativePath: string;
  absolutePath: string;
  action: 'create' | 'merge' | 'overwrite_with_backup' | 'inject_sqlite';
  category:
    | 'chat_session'
    | 'instructions'
    | 'skill'
    | 'prompt'
    | 'artifact'
    | 'knowledge'
    | 'workspace'
    | 'manifest';
  bytesEstimate: number;
  backupPath?: string;
}

export interface CopilotMigrationResult {
  dryRun: boolean;
  sourceKind: CopilotSourceKind;
  targetPlatform: CopilotTargetPlatform;
  deliveryMode: CopilotDeliveryMode;
  outputPackage: CopilotOutputPackage;
  outputPath: string;
  archivePath: string | null;
  handoffFilePath: string | null;
  conversationsConverted: number;
  turnsConverted: number;
  artifactsCopied: number;
  customizationsConverted: {
    rules: number;
    skills: number;
    workflows: number;
  };
  vsCodeInjectedSessions: number;
  vsCodeStateDbBackupPath: string | null;
  plannedFiles: CopilotMigrationFileAction[];
  warnings: string[];
  nextSteps: string[];
}
