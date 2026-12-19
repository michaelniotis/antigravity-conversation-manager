import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowUpDown,
  CheckSquare,
  Clock,
  Copy,
  Eye,
  FileDown,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  FolderTree,
  GitFork,
  HardDriveDownload,
  History,
  Layers,
  Link2,
  MessageSquarePlus,
  Pencil,
  Pin,
  Plus,
  Search,
  Send,
  Settings,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BackupFormat,
  BackupRecord,
  ConversationEntry,
  LlmExportOptions,
  LlmExportResult,
  MigrateSourceMode,
  MoveConversationMode,
  PathRewriteRule,
  ProjectSummary,
  RepairLinksResult,
  TranscriptPreviewResult,
  TranscriptSearchMatch,
  UnregisteredProjectFolder,
} from '../../shared/types';
import { formatBytes, formatTimeAgo } from '../utils';
import {
  ExportForLlmModal,
  type LlmExportModalInitialState,
} from './ExportForLlmModal';

interface ProjectsTabProps {
  projects: ProjectSummary[];
  conversations: ConversationEntry[];
  backups: BackupRecord[];
  unregisteredFolders: UnregisteredProjectFolder[];
  projectsRoot: string;
  backupRoot: string;
  lsConnected: boolean;
  canUpdateContext: boolean;
  canSendMessage: boolean;
  initialProjectId?: string;
  initialConversationId?: string;
  busy: boolean;
  onPreviewTranscript: (conversationId: string, offset: number, query?: string) => Promise<TranscriptPreviewResult>;
  onUpdateConversation: (
    conversationId: string,
    annotations: { title?: string; tags?: string[]; archived?: boolean; pinned?: boolean },
  ) => Promise<void>;
  onForkConversation: (params: {
    sourceConversationId: string;
    targetProjectId: string;
    newTitle: string;
    tags: string[];
    copyPlansAndScratch: boolean;
  }) => Promise<void>;
  onDeleteConversation: (
    conversationId: string,
    confirmId: string,
    createBackupFirst: boolean,
  ) => Promise<void>;
  onCreateProject: (params: {
    name: string;
    folderPath: string;
    createFolderIfMissing: boolean;
  }) => Promise<void>;
  onMoveConversation: (params: {
    conversationId: string;
    targetProjectId: string;
    mode: MoveConversationMode;
    archiveOriginal: boolean;
    copyPlansAndScratch: boolean;
  }) => Promise<void>;
  onMigrateProject: (params: {
    projectId: string;
    sourceFolderPath?: string;
    targetFolderPath: string;
    sourceMode: MigrateSourceMode;
    newName?: string;
  }) => Promise<void>;
  onRenameUpdateProject: (params: {
    projectId: string;
    name?: string;
    sourceFolderPath?: string;
    targetFolderPath?: string;
    pathChangeMode?: 'rename' | 'migrate' | 'rebind_only';
    sourceMode?: MigrateSourceMode;
  }) => Promise<void>;
  onAddProjectFolder?: (params: {
    projectId: string;
    folderPath: string;
    createFolderIfMissing: boolean;
    makePrimary: boolean;
  }) => Promise<void>;
  onRemoveProjectFolder?: (params: {
    projectId: string;
    folderPath: string;
  }) => Promise<void>;
  onSetPrimaryProjectFolder?: (params: {
    projectId: string;
    folderPath: string;
  }) => Promise<void>;
  workspaceBookmarks?: string[];
  onNotify?: (kind: 'info' | 'success' | 'warning' | 'danger', text: string) => void;
  onDeleteProject: (params: {
    projectId: string;
    confirmName?: string;
    deleteFolderFromDisk?: boolean;
  }) => Promise<void>;
  onDeleteEmptyProjects: (params: {
    projectIds: string[];
    deleteEmptyFoldersFromDisk?: boolean;
  }) => Promise<void>;
  onBackupConversation: (params: {
    conversationId: string;
    format: BackupFormat;
    outputDir?: string;
  }) => Promise<void>;
  onBackupProject: (params: {
    projectId: string;
    format: BackupFormat;
    includeWorkspace: boolean;
    excludeHeavyBuildDirs: boolean;
    outputDir?: string;
  }) => Promise<void>;
  onOpenConfig: () => void;
  onRequestLiveDeleteViaChat?: (conv: ConversationEntry, createBackupFirst: boolean) => Promise<void>;
  onBulkDeleteConversations: (
    conversationIds: string[],
    confirmPhrase: string,
    createBackupFirst: boolean,
  ) => Promise<void>;
  onBulkMoveConversations: (params: {
    conversationIds: string[];
    targetProjectId: string;
    mode: MoveConversationMode;
    archiveOriginal: boolean;
    copyPlansAndScratch: boolean;
  }) => Promise<void>;
  onBulkBackupConversations: (params: {
    conversationIds: string[];
    format: BackupFormat;
    outputDir?: string;
  }) => Promise<void>;
  onRequestBulkLiveDeleteViaChat?: (
    convs: ConversationEntry[],
    createBackupFirst: boolean,
  ) => Promise<void>;
  onRequestLiveMoveViaChat?: (params: {
    convs: ConversationEntry[];
    targetProject: ProjectSummary;
    copyPlansAndScratch: boolean;
    archiveOriginal: boolean;
    deleteOriginal: boolean;
  }) => Promise<void>;
  onAttachContextToChat?: (conv: ConversationEntry) => Promise<void>;
  onJumpToArtifacts: (conversationId: string, projectId: string) => void;
  onJumpToTree?: (scopeKind: 'workspace' | 'conversation', targetId: string, folderPath?: string) => void;
  onJumpToScheduled?: (sidecarId: string) => void;
  onSyncProjectArtifacts?: (projectId?: string) => Promise<void>;
  onRepairLegacyLinks?: (params: {
    rules: PathRewriteRule[];
    includeChatDbs?: boolean;
    includeBrainMarkdown?: boolean;
    includeTranscripts?: boolean;
    includeWorkspaceFiles?: boolean;
    includeGlobalSkills?: boolean;
    excludeConversationIds?: string[];
    dryRun?: boolean;
  }) => Promise<RepairLinksResult>;
  onSearchTranscripts?: (query: string, projectId?: string) => Promise<TranscriptSearchMatch[]>;
  onExportConversationMarkdown?: (conversationId: string) => Promise<void>;
  onOpenFile?: (filePath: string) => Promise<void>;
  onExportForLlm?: (options: LlmExportOptions) => Promise<LlmExportResult>;
  onOpenExportPath?: (targetPath: string, action: 'open' | 'reveal') => Promise<void>;
  garbageCount?: number;
  onOpenCleanGarbage?: () => void;
}

function joinChildPath(baseDir: string, name: string): string {
  const cleanBase = baseDir.replace(/[\\/]+$/, '');
  const cleanChild = name.trim().replace(/[<>:"/\\|?*]+/g, '-');
  if (!cleanChild) return cleanBase;
  const sep = cleanBase.includes('\\') || /^[a-zA-Z]:/.test(cleanBase) ? '\\' : '/';
  return `${cleanBase}${sep}${cleanChild}`;
}

function getParentDir(targetPath: string): string {
  const clean = targetPath.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  return idx > 0 ? clean.slice(0, idx) : clean;
}

function normalizePathCmp(p: string): string {
  return p.trim().replace(/[\\/]+$/, '').toLowerCase();
}

function isProtectedPathClient(targetPath: string, projectsRoot: string): boolean {
  const cmp = normalizePathCmp(targetPath);
  if (!cmp) return true;
  if (/^[a-z]:$/.test(cmp) || cmp === 'g:\\my drive') return true;
  return cmp === normalizePathCmp(projectsRoot);
}

export const ProjectsTab: React.FC<ProjectsTabProps> = ({
  projects,
  conversations,
  backups,
  unregisteredFolders,
  projectsRoot,
  backupRoot,
  lsConnected,
  canUpdateContext,
  canSendMessage,
  initialProjectId,
  initialConversationId,
  busy,
  onPreviewTranscript,
  onUpdateConversation,
  onForkConversation,
  onDeleteConversation,
  onCreateProject,
  onMoveConversation,
  onMigrateProject,
  onRenameUpdateProject,
  onAddProjectFolder,
  onRemoveProjectFolder,
  onSetPrimaryProjectFolder,
  workspaceBookmarks,
  onNotify,
  onDeleteProject,
  onDeleteEmptyProjects,
  onBackupConversation,
  onBackupProject,
  onOpenConfig,
  onRequestLiveDeleteViaChat,
  onBulkDeleteConversations,
  onBulkMoveConversations,
  onBulkBackupConversations,
  onRequestBulkLiveDeleteViaChat,
  onRequestLiveMoveViaChat,
  onAttachContextToChat,
  onJumpToArtifacts,
  onJumpToTree,
  onJumpToScheduled,
  onSyncProjectArtifacts,
  onRepairLegacyLinks,
  onSearchTranscripts,
  onExportConversationMarkdown,
  onOpenFile,
  onExportForLlm,
  onOpenExportPath,
  garbageCount,
  onOpenCleanGarbage,
}) => {
  const [selectedProjectId, setSelectedProjectId] = useState<string>(initialProjectId || 'ALL');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [quickFilter, setQuickFilter] = useState<'ALL' | 'HEAVY' | 'ARTIFACTS' | 'TRANSCRIPT' | 'SCHEDULED'>('ALL');
  const [showScheduledOnly, setShowScheduledOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<
    'updated_desc' | 'updated_asc' | 'size_desc' | 'steps_desc' | 'pinned_first' | 'title_asc'
  >('updated_desc');
  const [showArchived, setShowArchived] = useState<boolean>(false);
  const [showGarbage, setShowGarbage] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');
  const [transcriptMatches, setTranscriptMatches] = useState<TranscriptSearchMatch[] | null>(null);
  const [searchingTranscripts, setSearchingTranscripts] = useState<boolean>(false);
  const [transcriptRoleFilter, setTranscriptRoleFilter] = useState<string>('ALL');

  useEffect(() => {
    if (initialProjectId) {
      setSelectedProjectId(initialProjectId);
    }
  }, [initialProjectId]);

  const [transcript, setTranscript] = useState<TranscriptPreviewResult | null>(null);
  const [transcriptConv, setTranscriptConv] = useState<ConversationEntry | null>(null);
  const [transcriptQuery, setTranscriptQuery] = useState<string>('');
  const [transcriptLoading, setTranscriptLoading] = useState<boolean>(false);
  const [llmExportModal, setLlmExportModal] = useState<LlmExportModalInitialState | null>(null);

  const [editModal, setEditModal] = useState<{
    conv: ConversationEntry;
    title: string;
    tags: string;
  } | null>(null);

  const [forkModal, setForkModal] = useState<{
    conv: ConversationEntry;
    targetProjectId: string;
    newTitle: string;
    tags: string;
    copyPlans: boolean;
  } | null>(null);

  const [deleteModal, setDeleteModal] = useState<{
    conv: ConversationEntry;
    confirmInput: string;
    createBackupFirst: boolean;
  } | null>(null);

  const [newProjectModal, setNewProjectModal] = useState<{
    name: string;
    folderPath: string;
    folderManuallyEdited: boolean;
    createFolderIfMissing: boolean;
  } | null>(null);

  const [moveModal, setMoveModal] = useState<{
    conv: ConversationEntry;
    targetProjectId: string;
    mode: MoveConversationMode;
    archiveOriginal: boolean;
    deleteOriginal: boolean;
    copyPlansAndScratch: boolean;
  } | null>(null);

  const [migrateModal, setMigrateModal] = useState<{
    project: ProjectSummary;
    sourceFolderPath: string;
    targetFolderPath: string;
    newName: string;
    sourceMode: MigrateSourceMode;
  } | null>(null);

  const [editProjectModal, setEditProjectModal] = useState<{
    project: ProjectSummary;
    name: string;
    sourceFolderPath: string;
    targetFolderPath: string;
    renameFolderWithName: boolean;
    pathChangeMode: 'rename' | 'migrate' | 'rebind_only';
    sourceMode: MigrateSourceMode;
  } | null>(null);

  const [addFolderModal, setAddFolderModal] = useState<{
    project: ProjectSummary;
    folderPath: string;
    createFolderIfMissing: boolean;
    makePrimary: boolean;
  } | null>(null);

  const [unlinkFolderModal, setUnlinkFolderModal] = useState<{
    project: ProjectSummary;
    folderPath: string;
  } | null>(null);

  const copyFolderPath = async (folderPath: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(folderPath);
        onNotify?.('success', `Copied path: ${folderPath}`);
        return;
      }
    } catch {
      // fall through
    }
    onNotify?.('info', folderPath);
  };

  const openRenameProjectModal = (p: ProjectSummary, sourceFolderPath?: string) => {
    const chosenSource = sourceFolderPath || p.workspacePaths[0] || '';
    setEditProjectModal({
      project: p,
      name: p.name,
      sourceFolderPath: chosenSource,
      targetFolderPath: chosenSource,
      renameFolderWithName: false,
      pathChangeMode: 'rename',
      sourceMode: 'keep_source',
    });
  };

  const [deleteProjectModal, setDeleteProjectModal] = useState<{
    project: ProjectSummary;
    deleteFolderFromDisk: boolean;
  } | null>(null);

  const [deleteEmptyModal, setDeleteEmptyModal] = useState<{
    selectedIds: Set<string>;
    deleteEmptyFoldersFromDisk: boolean;
  } | null>(null);

  const [backupModal, setBackupModal] = useState<{
    kind: 'conversation' | 'project';
    targetId: string;
    targetName: string;
    format: BackupFormat;
    includeWorkspace: boolean;
    excludeHeavyBuildDirs: boolean;
    outputDir: string;
  } | null>(null);

  const [showBackupsModal, setShowBackupsModal] = useState(false);

  const [repairLinksModal, setRepairLinksModal] = useState<{
    rules: Array<{ oldPath: string; newPath: string }>;
    includeChatDbs: boolean;
    includeBrainMarkdown: boolean;
    includeTranscripts: boolean;
    includeWorkspaceFiles: boolean;
    includeGlobalSkills: boolean;
    excludeConversationIds: string;
    preview: RepairLinksResult | null;
    running: boolean;
  } | null>(null);

  const [selectedConvIds, setSelectedConvIds] = useState<Set<string>>(new Set());
  const [bulkDeleteModal, setBulkDeleteModal] = useState<{
    confirmInput: string;
    createBackupFirst: boolean;
  } | null>(null);
  const [bulkMoveModal, setBulkMoveModal] = useState<{
    targetProjectId: string;
    mode: MoveConversationMode;
    archiveOriginal: boolean;
    deleteOriginal: boolean;
    copyPlansAndScratch: boolean;
  } | null>(null);
  const [bulkBackupModal, setBulkBackupModal] = useState<{
    format: BackupFormat;
    outputDir: string;
  } | null>(null);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  const isProjectDeletable = (p: ProjectSummary) =>
    Boolean(p.hasConfigFile) &&
    !p.isSidecar &&
    p.id !== 'orphan-brain-folders' &&
    ((p.id !== 'outside-of-project' && p.id !== 'default-cli-project') ||
      p.workspacePaths.length > 0);

  const getNonGarbageCount = (p: ProjectSummary) =>
    p.nonGarbageConversationCount ?? p.conversationCount;

  const getGarbageStubCount = (p: ProjectSummary) => p.garbageStubCount ?? 0;

  const realProjects = useMemo(
    () => projects.filter((p) => !p.isVirtual && p.workspacePaths.length > 0),
    [projects],
  );

  const deletableEmptyProjects = useMemo(
    () => projects.filter((p) => isProjectDeletable(p) && getNonGarbageCount(p) === 0),
    [projects],
  );

  const garbageStubCount = useMemo(
    () => conversations.filter((c) => c.isGarbageStub).length,
    [conversations],
  );

  const scheduledProjectsCount = useMemo(
    () => projects.filter((p) => Boolean(p.scheduledSidecarId)).length,
    [projects],
  );

  const visibleProjects = useMemo(
    () => (showScheduledOnly ? projects.filter((p) => Boolean(p.scheduledSidecarId)) : projects),
    [projects, showScheduledOnly],
  );

  const filteredConversations = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = conversations.filter((c) => {
      if (selectedProjectId !== 'ALL' && c.projectId !== selectedProjectId) return false;
      if (sourceFilter !== 'ALL' && c.source !== sourceFilter) return false;
      if (!showArchived && c.archived) return false;
      if (!showGarbage && c.isGarbageStub) return false;
      if (quickFilter === 'HEAVY' && c.totalBytes < 50 * 1024 * 1024) return false;
      if (quickFilter === 'ARTIFACTS' && c.artifactCount === 0) return false;
      if (quickFilter === 'TRANSCRIPT' && !c.hasTranscript) return false;
      if (quickFilter === 'SCHEDULED' && !c.scheduledSidecarId) return false;
      if (q) {
        const hay = `${c.title} ${c.id} ${c.projectName} ${c.workspacePath || ''} ${c.tags.join(' ')} ${c.parentTitle || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const compareFn = (a: ConversationEntry, b: ConversationEntry): number => {
      switch (sortBy) {
        case 'updated_asc':
          return (Date.parse(a.updatedAt || '') || 0) - (Date.parse(b.updatedAt || '') || 0);
        case 'size_desc':
          return b.totalBytes - a.totalBytes;
        case 'steps_desc':
          return b.stepCount - a.stepCount;
        case 'pinned_first':
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
        case 'title_asc':
          return a.title.localeCompare(b.title);
        default:
          return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
      }
    };

    const sorted = [...filtered].sort(compareFn);
    // Place child subagents inline immediately beneath their parent when both are visible
    const visibleIdSet = new Set(sorted.map((c) => c.id));
    const childrenByParent = new Map<string, ConversationEntry[]>();
    const topLevel: ConversationEntry[] = [];
    for (const c of sorted) {
      if (c.parentConversationId && visibleIdSet.has(c.parentConversationId)) {
        const list = childrenByParent.get(c.parentConversationId) ?? [];
        list.push(c);
        childrenByParent.set(c.parentConversationId, list);
      } else {
        topLevel.push(c);
      }
    }
    const ordered: ConversationEntry[] = [];
    for (const parent of topLevel) {
      ordered.push(parent);
      const children = childrenByParent.get(parent.id);
      if (children) {
        ordered.push(...children);
      }
    }
    return ordered;
  }, [conversations, selectedProjectId, sourceFilter, quickFilter, sortBy, showArchived, showGarbage, query]);

  const selectSubagentsForParent = (parentId: string) => {
    const childIds = conversations
      .filter((c) => c.parentConversationId === parentId)
      .map((c) => c.id);
    if (childIds.length === 0) return;
    setSelectedConvIds((prev) => {
      const next = new Set(prev);
      for (const cid of childIds) next.add(cid);
      return next;
    });
  };

  const runTranscriptSearch = async () => {
    const trimmed = query.trim();
    if (!onSearchTranscripts || !trimmed) {
      setTranscriptMatches(null);
      return;
    }
    setSearchingTranscripts(true);
    try {
      const res = await onSearchTranscripts(trimmed, selectedProjectId);
      setTranscriptMatches(res);
    } finally {
      setSearchingTranscripts(false);
    }
  };

  const selectedUniqueConvs = useMemo(() => {
    const map = new Map<string, ConversationEntry>();
    for (const c of conversations) {
      if (!selectedConvIds.has(c.id)) continue;
      const existing = map.get(c.id);
      if (!existing || (existing.source !== 'antigravity' && c.source === 'antigravity')) {
        map.set(c.id, c);
      }
    }
    return Array.from(map.values());
  }, [conversations, selectedConvIds]);

  const selectedTotalBytes = useMemo(
    () => selectedUniqueConvs.reduce((sum, c) => sum + c.totalBytes, 0),
    [selectedUniqueConvs],
  );

  const visibleUniqueIds = useMemo(
    () => Array.from(new Set(filteredConversations.map((c) => c.id))),
    [filteredConversations],
  );

  const visibleGhostIds = useMemo(
    () => Array.from(new Set(filteredConversations.filter((c) => c.isGhost).map((c) => c.id))),
    [filteredConversations],
  );

  const toggleConvSelection = (id: string) => {
    setSelectedConvIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openTranscript = async (conv: ConversationEntry, offset = 0, q = '') => {
    setTranscriptConv(conv);
    setTranscriptQuery(q);
    setTranscriptRoleFilter('ALL');
    setTranscriptLoading(true);
    try {
      const res = await onPreviewTranscript(conv.id, offset, q);
      setTranscript(res);
    } finally {
      setTranscriptLoading(false);
    }
  };

  return (
    <div className="split-2">
      <div className="list-stack" style={{ gap: 10, alignSelf: 'start' }}>
        <div className="card">
          <div className="card-header">
            <span>Projects ({projects.length})</span>
            <div className="toolbar">
              {onSyncProjectArtifacts && (
                <button
                  className="btn sm"
                  disabled={busy}
                  title="Organize reflected .artifacts/{brain,exports,backups} folders inside every registered project"
                  onClick={() => void onSyncProjectArtifacts()}
                >
                  <Layers size={12} /> Sync .artifacts/
                </button>
              )}
              {onRepairLegacyLinks && (
                <button
                  className="btn sm"
                  disabled={busy}
                  title="Rewrite old workspace paths across chat step DBs, brain/*.md artifacts, transcripts, workspace files, and skills"
                  onClick={() =>
                    setRepairLinksModal({
                      rules: [
                        {
                          oldPath: '',
                          newPath: selectedProject?.workspacePaths?.[0] || projectsRoot,
                        },
                      ],
                      includeChatDbs: true,
                      includeBrainMarkdown: true,
                      includeTranscripts: true,
                      includeWorkspaceFiles: true,
                      includeGlobalSkills: true,
                      excludeConversationIds: '',
                      preview: null,
                      running: false,
                    })
                  }
                >
                  <Link2 size={12} /> Repair Links
                </button>
              )}
              <button
                className="btn sm"
                onClick={() => setShowBackupsModal(true)}
              >
                <History size={12} /> Backups ({backups.length})
              </button>
              {onExportForLlm && (
                <button
                  className="btn sm"
                  disabled={busy}
                  title="Export a project, conversation, or backup archive into universal Markdown or JSON for any 3rd-party LLM"
                  onClick={() =>
                    setLlmExportModal({
                      sourceKind:
                        selectedProject && !selectedProject.isVirtual
                          ? 'project'
                          : realProjects[0] || projects[0]
                            ? 'project'
                            : 'backup_archive',
                      targetId:
                        selectedProject?.id || realProjects[0]?.id || projects[0]?.id,
                      sourceFilePath: backups.find((b) => b.fileStillExists)?.archivePath,
                    })
                  }
                >
                  <Send size={12} /> Export for LLM
                </button>
              )}
              {deletableEmptyProjects.length > 0 && (
                <button
                  className="btn sm danger"
                  disabled={busy}
                  title="Delete multiple 0-conversation project registrations"
                  onClick={() =>
                    setDeleteEmptyModal({
                      selectedIds: new Set(deletableEmptyProjects.map((p) => p.id)),
                      deleteEmptyFoldersFromDisk: false,
                    })
                  }
                >
                  <Trash2 size={12} /> Delete Empty ({deletableEmptyProjects.length})
                </button>
              )}
              <button
                className="btn sm primary"
                disabled={busy}
                onClick={() =>
                  setNewProjectModal({
                    name: '',
                    folderPath: '',
                    folderManuallyEdited: false,
                    createFolderIfMissing: true,
                  })
                }
              >
                <Plus size={12} /> New
              </button>
            </div>
          </div>

          <div className="list-row" style={{ padding: '6px 8px' }}>
            <span className="stat-label mono truncate" style={{ flex: 1 }} title={projectsRoot}>
              Root: {projectsRoot}
            </span>
            {scheduledProjectsCount > 0 && (
              <button
                type="button"
                className={`btn sm ${showScheduledOnly ? 'primary' : ''}`}
                title="Show only projects with an attached scheduled automation"
                onClick={() => setShowScheduledOnly((v) => !v)}
              >
                <Clock size={11} /> Scheduled ({scheduledProjectsCount})
              </button>
            )}
            <button className="btn sm" onClick={onOpenConfig} title="Configure directories in Config tab">
              <Settings size={11} /> Configure
            </button>
          </div>

          <div className="list-stack">
            <button
              className={`list-row ${selectedProjectId === 'ALL' ? 'selected' : ''}`}
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
              onClick={() => setSelectedProjectId('ALL')}
            >
              <strong>All Projects &amp; Workspaces</strong>
              <span className="badge tabular">{conversations.length}</span>
            </button>
            {visibleProjects.map((p, idx) => {
              const showVirtualDivider =
                p.isVirtual && (idx === 0 || !visibleProjects[idx - 1]?.isVirtual);
              return (
                <React.Fragment key={p.id}>
                  {showVirtualDivider && (
                    <div className="virtual-scope-divider">Virtual Scopes</div>
                  )}
                  <div
                    role="button"
                    tabIndex={0}
                    className={`list-row ${p.isVirtual ? 'virtual-scope' : ''} ${selectedProjectId === p.id ? 'selected' : ''}`}
                    style={{ width: '100%', textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
                    onClick={() => setSelectedProjectId(p.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedProjectId(p.id);
                      }
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                        <span className="truncate" style={{ fontWeight: 600 }}>
                          {p.name}
                        </span>
                        {p.scheduledSidecarId && (
                          <span
                            className={`badge ${p.scheduledEnabled === false ? 'warning' : 'info'}`}
                            style={{ fontSize: 9, padding: '0 4px', lineHeight: '14px' }}
                            title={`Scheduled sidecar: ${p.scheduledSidecarId}${p.scheduledCron ? ` (${p.scheduledCron})` : ''}`}
                          >
                            <Clock size={9} /> {p.scheduledEnabled === false ? 'PAUSED' : 'SCHED'}
                          </span>
                        )}
                        {p.isVirtual && (
                          <span
                            className="badge virtual"
                            style={{ fontSize: 9, padding: '0 4px', lineHeight: '14px' }}
                          >
                            VIRTUAL
                          </span>
                        )}
                      </div>
                      <div
                        style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}
                        title={p.workspacePaths.length > 0 ? p.workspacePaths.join('\n') : undefined}
                      >
                        <div className={`stat-label mono truncate ${p.isVirtual ? 'virtual-label' : ''}`} style={{ flex: 1, minWidth: 0 }}>
                          {p.workspacePaths[0] || (p.isVirtual ? 'Virtual scope' : p.id)}
                        </div>
                        {p.workspacePaths.length > 1 && (
                          <span
                            className="badge info tabular"
                            style={{ fontSize: 9, padding: '0 4px', lineHeight: '14px', flexShrink: 0 }}
                            title={`${p.workspacePaths.length} folders:\n${p.workspacePaths.join('\n')}`}
                          >
                            +{p.workspacePaths.length - 1}
                          </span>
                        )}
                      </div>
                    </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {!p.isVirtual && (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      title={`Rename ${p.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openRenameProjectModal(p);
                      }}
                    >
                      <Pencil size={11} />
                    </button>
                  )}
                  {isProjectDeletable(p) && getNonGarbageCount(p) === 0 && (
                    <button
                      type="button"
                      className="btn sm danger"
                      disabled={busy}
                      title={
                        getGarbageStubCount(p) > 0
                          ? `Delete empty project ${p.name} (auto-cleans ${getGarbageStubCount(p)} garbage stub(s))`
                          : `Delete empty project ${p.name}`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteProjectModal({
                          project: p,
                          deleteFolderFromDisk: false,
                        });
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                  {p.tokenMetrics && (
                    <span
                      className="stat-label tabular"
                      title={`Prompt: ${p.tokenMetrics.promptTokens.toLocaleString()} | Est: $${p.tokenMetrics.estimatedUsd.toFixed(2)}`}
                    >
                      {(p.tokenMetrics.promptTokens / 1_000_000).toFixed(1)}M &middot; $
                      {p.tokenMetrics.estimatedUsd.toFixed(2)}
                    </span>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                    <span className="badge tabular">{p.conversationCount}</span>
                    <span className="stat-label tabular">{formatBytes(p.totalBytes)}</span>
                  </div>
                </div>
              </div>
                </React.Fragment>
              );
            })}
          </div>
        </div>

        {unregisteredFolders.length > 0 && (
          <div className="card">
            <div className="card-header">
              <span>Unregistered Folders ({unregisteredFolders.length})</span>
            </div>
            <div className="list-stack">
              {unregisteredFolders.map((folder) => (
                <div key={folder.fullPath} className="list-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="truncate" style={{ fontWeight: 600 }}>
                      {folder.name}
                    </div>
                    <div className="stat-label mono truncate">
                      {folder.fullPath} &middot; {folder.fileCount} items
                    </div>
                  </div>
                  <button
                    className="btn sm primary"
                    disabled={busy}
                    onClick={() =>
                      onCreateProject({
                        name: folder.name,
                        folderPath: folder.fullPath,
                        createFolderIfMissing: false,
                      })
                    }
                  >
                    Register
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="list-stack" style={{ gap: 10 }}>
        {selectedProject && (
          <div className={`card ${selectedProject.isVirtual ? 'virtual-scope' : ''}`}>
            <div className="card-header">
              <div style={{ minWidth: 0, flex: '1 1 220px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>{selectedProject.name}</span>
                  {selectedProject.isVirtual && (
                    <span className="badge virtual">Virtual Scope</span>
                  )}
                  {selectedProject.scheduledSidecarId && (
                    <span
                      className={`badge ${selectedProject.scheduledEnabled === false ? 'warning' : 'info'}`}
                      title={`Scheduled sidecar ${selectedProject.scheduledSidecarId}`}
                    >
                      <Clock size={10} /> Scheduled
                      {selectedProject.scheduledCron ? `: ${selectedProject.scheduledCron}` : ''}
                      {selectedProject.scheduledEnabled === false ? ' (Paused)' : ''}
                    </span>
                  )}
                  {selectedProject.tokenMetrics && (
                    <span
                      className="badge success tabular"
                      title={`Prompt: ${selectedProject.tokenMetrics.promptTokens.toLocaleString()} | Out: ${selectedProject.tokenMetrics.outputTokens.toLocaleString()} | Think: ${selectedProject.tokenMetrics.thinkingTokens.toLocaleString()} | Peak Ctx: ${selectedProject.tokenMetrics.peakContextTokens.toLocaleString()}`}
                    >
                      {(selectedProject.tokenMetrics.promptTokens / 1_000_000).toFixed(1)}M tok &middot; $
                      {selectedProject.tokenMetrics.estimatedUsd.toFixed(2)}
                    </span>
                  )}
                </div>
                {selectedProject.isVirtual || selectedProject.workspacePaths.length === 0 ? (
                  <div className={`stat-label mono truncate ${selectedProject.isVirtual ? 'virtual-label' : ''}`}>
                    {selectedProject.isVirtual ? `Virtual scope · ${selectedProject.id}` : selectedProject.id}
                  </div>
                ) : (
                  <div className="stat-label mono">
                    {selectedProject.workspacePaths.length}{' '}
                    {selectedProject.workspacePaths.length === 1 ? 'folder' : 'folders'} configured
                  </div>
                )}
              </div>
              <div className="toolbar">
                {!selectedProject.isVirtual && (
                  <button
                    className="btn sm"
                    disabled={busy}
                    onClick={() => openRenameProjectModal(selectedProject)}
                  >
                    <Pencil size={12} /> Rename Project
                  </button>
                )}
                {!selectedProject.isVirtual && selectedProject.workspacePaths[0] && (
                  <button
                    className="btn sm"
                    disabled={busy}
                    onClick={() => {
                      const srcPath = selectedProject.workspacePaths[0];
                      setMigrateModal({
                        project: selectedProject,
                        sourceFolderPath: srcPath,
                        targetFolderPath: joinChildPath(projectsRoot, selectedProject.name),
                        newName: selectedProject.name,
                        sourceMode: 'keep_source',
                      });
                    }}
                  >
                    <FolderInput size={12} /> Migrate Folder
                  </button>
                )}
                {selectedProject.scheduledSidecarId && onJumpToScheduled && (
                  <button
                    className="btn sm"
                    disabled={busy}
                    onClick={() => onJumpToScheduled(selectedProject.scheduledSidecarId!)}
                  >
                    <Clock size={12} /> Edit Schedule
                  </button>
                )}
                {!selectedProject.isVirtual && onJumpToTree && (
                  <button
                    className="btn sm"
                    disabled={busy}
                    onClick={() => onJumpToTree('workspace', selectedProject.id)}
                  >
                    <FolderTree size={12} /> Folder Tree
                  </button>
                )}
                {!selectedProject.isVirtual && selectedProject.workspacePaths[0] && onSyncProjectArtifacts && (
                  <button
                    className="btn sm"
                    disabled={busy}
                    title="Sync .artifacts/{brain,exports,backups} for this project"
                    onClick={() => void onSyncProjectArtifacts(selectedProject.id)}
                  >
                    <Layers size={12} /> Sync .artifacts/
                  </button>
                )}
                {onExportForLlm && (
                  <button
                    className="btn sm"
                    disabled={busy}
                    title="Export this project into universal Markdown or JSON for any 3rd-party LLM"
                    onClick={() =>
                      setLlmExportModal({
                        sourceKind: 'project',
                        targetId: selectedProject.id,
                        label: selectedProject.name,
                      })
                    }
                  >
                    <Send size={12} /> Export for LLM
                  </button>
                )}
                <button
                  className="btn sm primary"
                  disabled={busy}
                  onClick={() =>
                    setBackupModal({
                      kind: 'project',
                      targetId: selectedProject.id,
                      targetName: selectedProject.name,
                      format: 'zip',
                      includeWorkspace: !selectedProject.isVirtual,
                      excludeHeavyBuildDirs: true,
                      outputDir: '',
                    })
                  }
                >
                  <HardDriveDownload size={12} /> Backup Project
                </button>
                {isProjectDeletable(selectedProject) && (
                    <button
                      className="btn sm danger"
                      disabled={busy || getNonGarbageCount(selectedProject) > 0}
                      title={
                        getNonGarbageCount(selectedProject) > 0
                          ? `Move or delete all ${getNonGarbageCount(selectedProject)} real conversation(s) in this project before deleting`
                          : getGarbageStubCount(selectedProject) > 0
                            ? `Delete empty project registration (auto-cleans ${getGarbageStubCount(selectedProject)} garbage stub(s))`
                            : 'Delete empty project registration'
                      }
                      onClick={() =>
                        setDeleteProjectModal({
                          project: selectedProject,
                          deleteFolderFromDisk: false,
                        })
                      }
                    >
                      <Trash2 size={12} /> Delete
                    </button>
                  )}
              </div>
            </div>
            {!selectedProject.isVirtual && selectedProject.workspacePaths.length > 0 && (
              <div
                style={{
                  borderTop: '1px solid var(--border-2)',
                  marginTop: 8,
                  paddingTop: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="stat-label" style={{ fontWeight: 600 }}>
                    Project Folders ({selectedProject.workspacePaths.length})
                  </span>
                  {onAddProjectFolder && (
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      title="Attach an additional folder to this project in ~/.gemini/config/projects/"
                      onClick={() =>
                        setAddFolderModal({
                          project: selectedProject,
                          folderPath: '',
                          createFolderIfMissing: false,
                          makePrimary: false,
                        })
                      }
                    >
                      <FolderPlus size={11} /> + Add Folder
                    </button>
                  )}
                </div>
                <div className="list-stack" style={{ gap: 4 }}>
                  {selectedProject.workspacePaths.map((wp, idx) => {
                    const canUnlink = selectedProject.workspacePaths.length > 1;
                    return (
                      <div
                        key={wp}
                        className="list-row"
                        style={{ padding: '4px 8px', alignItems: 'center', gap: 8 }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                          <Folder size={13} style={{ color: 'var(--fg-info)', flexShrink: 0 }} />
                          {selectedProject.workspacePaths.length > 1 && idx === 0 && (
                            <span
                              className="badge info"
                              style={{ fontSize: 9, padding: '0 5px', lineHeight: '15px', flexShrink: 0 }}
                              title="Primary folder (used for .artifacts/ sync and default backup routing)"
                            >
                              Primary
                            </span>
                          )}
                          <span className="mono truncate" style={{ fontSize: 12 }} title={wp}>
                            {wp}
                          </span>
                        </div>
                        <div className="toolbar" style={{ gap: 4, flexShrink: 0 }}>
                          {onJumpToTree && (
                            <button
                              type="button"
                              className="btn sm"
                              disabled={busy}
                              title={`Inspect folder tree for ${wp}`}
                              onClick={() => onJumpToTree('workspace', selectedProject.id, wp)}
                            >
                              <FolderTree size={11} /> Tree
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn sm"
                            title={`Copy path: ${wp}`}
                            onClick={() => void copyFolderPath(wp)}
                          >
                            <Copy size={11} />
                          </button>
                          {idx > 0 && onSetPrimaryProjectFolder && (
                            <button
                              type="button"
                              className="btn sm"
                              disabled={busy}
                              title="Promote to Primary folder (index 0)"
                              onClick={() =>
                                void onSetPrimaryProjectFolder({
                                  projectId: selectedProject.id,
                                  folderPath: wp,
                                })
                              }
                            >
                              <Star size={11} /> Set Primary
                            </button>
                          )}
                          {onRemoveProjectFolder && (
                            <button
                              type="button"
                              className="btn sm danger"
                              disabled={busy || !canUnlink}
                              title={
                                canUnlink
                                  ? `Unlink "${wp}" from project (files on disk remain untouched)`
                                  : 'Cannot unlink the last remaining folder of a workspace project'
                              }
                              onClick={() =>
                                setUnlinkFolderModal({
                                  project: selectedProject,
                                  folderPath: wp,
                                })
                              }
                            >
                              <X size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="card">
          <div className="toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 180 }}>
              <Search size={14} />
              <input
                className="input"
                style={{ width: '100%' }}
                placeholder="Search conversations, UUIDs, tags, workspace..."
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (!e.target.value.trim()) setTranscriptMatches(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && query.trim() && onSearchTranscripts) {
                    void runTranscriptSearch();
                  }
                }}
              />
            </div>
            {onSearchTranscripts && (
              <button
                className="btn sm"
                type="button"
                disabled={searchingTranscripts || !query.trim()}
                title="Full-text search inside transcript.jsonl and brain/*.md files"
                onClick={() => void runTranscriptSearch()}
              >
                <FileText size={12} /> {searchingTranscripts ? 'Searching...' : 'Search Transcripts'}
              </button>
            )}
            <select
              className="select"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
            >
              <option value="ALL">All Sources</option>
              <option value="antigravity">GUI (antigravity)</option>
              <option value="antigravity-cli">CLI (antigravity-cli)</option>
              <option value="orphan">Orphan brain/</option>
            </select>
            <select
              className="select"
              value={quickFilter}
              onChange={(e) =>
                setQuickFilter(
                  e.target.value as 'ALL' | 'HEAVY' | 'ARTIFACTS' | 'TRANSCRIPT' | 'SCHEDULED',
                )
              }
            >
              <option value="ALL">All Conversations</option>
              <option value="HEAVY">Heavy (&ge; 50 MB)</option>
              <option value="ARTIFACTS">Has Artifacts</option>
              <option value="TRANSCRIPT">Has Transcript</option>
              <option value="SCHEDULED">Scheduled Runs</option>
            </select>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ArrowUpDown size={13} />
              <select
                className="select"
                value={sortBy}
                aria-label="Sort conversations"
                onChange={(e) =>
                  setSortBy(
                    e.target.value as
                      | 'updated_desc'
                      | 'updated_asc'
                      | 'size_desc'
                      | 'steps_desc'
                      | 'pinned_first'
                      | 'title_asc',
                  )
                }
              >
                <option value="updated_desc">Newest First</option>
                <option value="updated_asc">Oldest First</option>
                <option value="size_desc">Largest Size</option>
                <option value="steps_desc">Most Steps</option>
                <option value="pinned_first">Pinned First</option>
                <option value="title_asc">Title A–Z</option>
              </select>
            </span>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              Show Archived
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={showGarbage}
                onChange={(e) => setShowGarbage(e.target.checked)}
              />
              Show Garbage{garbageStubCount > 0 ? ` (${garbageStubCount})` : ''}
            </label>
          </div>
          {!lsConnected && (
            <div className="stat-label">
              Local SQLite &amp; filesystem mode: Read, SQLite Rebind, Local Delete, Bulk Actions, Migrate, Backup &amp; Transcript Preview work offline.{' '}
              {canSendMessage
                ? 'Use Side Panel live delete for active Antigravity sessions, or set an optional session LS override in Config.'
                : 'Live LS mutations can be enabled via optional session LS override in Config.'}
            </div>
          )}
          <div className="toolbar" style={{ justifyContent: 'space-between' }}>
            <div className="toolbar">
              <button
                className="btn sm"
                disabled={busy || visibleUniqueIds.length === 0}
                onClick={() => setSelectedConvIds(new Set(visibleUniqueIds))}
              >
                Select All Visible ({visibleUniqueIds.length})
              </button>
              <button
                className="btn sm"
                disabled={busy || visibleGhostIds.length === 0}
                onClick={() => setSelectedConvIds(new Set(visibleGhostIds))}
              >
                Select Ghosts ({visibleGhostIds.length})
              </button>
              {selectedConvIds.size > 0 && (
                <button className="btn sm" onClick={() => setSelectedConvIds(new Set())}>
                  Clear ({selectedUniqueConvs.length})
                </button>
              )}
              {onOpenCleanGarbage && (
                <button className="btn sm" disabled={busy} onClick={onOpenCleanGarbage}>
                  <Sparkles size={12} /> Clean Garbage
                  {typeof garbageCount === 'number' && garbageCount > 0 ? ` (${garbageCount})` : ''}
                </button>
              )}
            </div>
            {selectedUniqueConvs.length > 0 && (
              <div className="toolbar">
                <button
                  className="btn sm"
                  disabled={busy}
                  onClick={() =>
                    setBulkMoveModal({
                      targetProjectId: realProjects[0]?.id || projects[0]?.id || 'outside-of-project',
                      mode: 'rebind_sqlite',
                      archiveOriginal: true,
                      deleteOriginal: false,
                      copyPlansAndScratch: true,
                    })
                  }
                >
                  <FolderInput size={12} /> Bulk Move ({selectedUniqueConvs.length})
                </button>
                <button
                  className="btn sm"
                  disabled={busy}
                  onClick={() => setBulkBackupModal({ format: 'zip', outputDir: '' })}
                >
                  <HardDriveDownload size={12} /> Bulk Backup ({selectedUniqueConvs.length})
                </button>
                {onExportForLlm && (
                  <button
                    className="btn sm primary"
                    disabled={busy}
                    title="Export selected conversations into universal Markdown or JSON for any 3rd-party LLM"
                    onClick={() =>
                      setLlmExportModal({
                        sourceKind: 'conversations_bulk',
                        conversationIds: selectedUniqueConvs.map((c) => c.id),
                      })
                    }
                  >
                    <Send size={12} /> Export for LLM ({selectedUniqueConvs.length})
                  </button>
                )}
                <button
                  className="btn sm danger"
                  disabled={busy}
                  onClick={() =>
                    setBulkDeleteModal({ confirmInput: '', createBackupFirst: true })
                  }
                >
                  <Trash2 size={12} /> Bulk Delete ({selectedUniqueConvs.length} &middot;{' '}
                  {formatBytes(selectedTotalBytes)})
                </button>
              </div>
            )}
          </div>
        </div>

        {transcriptMatches !== null && (
          <div className="card">
            <div className="card-header">
              <span>
                Transcript &amp; Markdown Matches ({transcriptMatches.length})
              </span>
              <button className="btn sm" onClick={() => setTranscriptMatches(null)}>
                Clear Matches
              </button>
            </div>
            {transcriptMatches.length === 0 ? (
              <div className="stat-label">No transcript or brain/*.md matches found for "{query.trim()}".</div>
            ) : (
              <div className="list-stack" style={{ maxHeight: 240, overflowY: 'auto' }}>
                {transcriptMatches.map((m, idx) => (
                  <div key={`${m.conversationId}:${m.stepIndex}:${idx}`} className="list-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong>{m.conversationTitle}</strong>
                        <span className="badge info">{m.projectName}</span>
                        <span className="badge">
                          {m.stepIndex >= 0 ? `Step #${m.stepIndex} · ${m.source}` : m.source}
                        </span>
                      </div>
                      <div className="stat-label truncate">{m.snippet}</div>
                    </div>
                    <div className="toolbar">
                      {m.stepIndex >= 0 ? (
                        <button
                          className="btn sm primary"
                          onClick={() => {
                            const conv = conversations.find((c) => c.id === m.conversationId);
                            if (conv) {
                              void openTranscript(conv, Math.max(0, m.stepIndex - 2), '');
                            }
                          }}
                        >
                          <Eye size={12} /> Jump to Step
                        </button>
                      ) : (
                        onOpenFile && (
                          <button className="btn sm primary" onClick={() => void onOpenFile(m.filePath)}>
                            <FileText size={12} /> Open File
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="list-stack">
          {filteredConversations.map((c) => {
            const isHighlighted = initialConversationId === c.id;
            const isChecked = selectedConvIds.has(c.id);
            const isInlineSubagent = Boolean(
              c.parentConversationId &&
                filteredConversations.some((p) => p.id === c.parentConversationId),
            );
            const sizeBreakdownTitle = `Brain: ${formatBytes(c.brainBytes)} · Recordings: ${formatBytes(c.recordingBytes)} · DB: ${formatBytes(c.dbBytes)}`;
            return (
              <div
                key={`${c.source}:${c.id}`}
                className={`card ${isHighlighted || isChecked ? 'selected' : ''}`}
                style={{
                  ...(isHighlighted || isChecked ? { borderColor: 'var(--ring)' } : {}),
                  ...(isInlineSubagent
                    ? { marginLeft: 22, borderLeft: '3px solid var(--fg-info)' }
                    : {}),
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0, flex: 1 }}>
                    <button
                      className="btn sm"
                      type="button"
                      onClick={() => toggleConvSelection(c.id)}
                      aria-label="Toggle conversation selection"
                      style={{ marginTop: 2 }}
                    >
                      {isChecked ? <CheckSquare size={14} /> : <Square size={14} />}
                    </button>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong>{c.title}</strong>
                      <span className="badge info">{c.projectName}</span>
                      <span className="badge">{c.source}</span>
                      {c.parentConversationId && (
                        <button
                          type="button"
                          className="badge info"
                          style={{ cursor: 'pointer', border: 'none' }}
                          title={`Jump to parent conversation (${c.parentConversationId})`}
                          onClick={() => setQuery(c.parentConversationId!)}
                        >
                          Subagent of {c.parentTitle || c.parentConversationId.slice(0, 8)}
                        </button>
                      )}
                      {c.pinned && <span className="badge success">Pinned</span>}
                      {c.archived && <span className="badge warning">Archived</span>}
                      {c.scheduledSidecarId && (
                        <span
                          className={`badge ${c.scheduledEnabled === false ? 'warning' : 'info'}`}
                          title={`Spawned by scheduled task ${c.scheduledSidecarId}${c.scheduledCron ? ` (${c.scheduledCron})` : ''}`}
                        >
                          <Clock size={10} /> Scheduled Run
                        </span>
                      )}
                      {c.tokenMetrics && (
                        <span
                          className="badge tabular"
                          title={`Model: ${c.tokenMetrics.primaryModel || 'unknown'} | Prompt: ${c.tokenMetrics.promptTokens.toLocaleString()} | Gen: ${(c.tokenMetrics.outputTokens + c.tokenMetrics.thinkingTokens).toLocaleString()} | Peak: ${c.tokenMetrics.peakContextTokens.toLocaleString()} (${c.tokenMetrics.compactions} compactions)`}
                        >
                          {c.tokenMetrics.promptTokens >= 1_000_000
                            ? `${(c.tokenMetrics.promptTokens / 1_000_000).toFixed(1)}M`
                            : `${(c.tokenMetrics.promptTokens / 1_000).toFixed(0)}K`}{' '}
                          tok &middot; ${c.tokenMetrics.estimatedUsd.toFixed(2)}
                        </span>
                      )}
                      {c.isGhost && (
                        <span
                          className="badge danger"
                          title="Summary row exists in SQLite/Antigravity cache, but conversation DB and brain/ files are already deleted"
                        >
                          Ghost (Empty)
                        </span>
                      )}
                      {c.tags.map((t) => (
                        <span key={t} className="badge">
                          #{t}
                        </span>
                      ))}
                    </div>
                    <div className="stat-label mono truncate">
                      {c.id} &middot; {c.stepCount} steps &middot; {formatTimeAgo(c.updatedAt)}
                      {c.workspacePath ? ` · ${c.workspacePath}` : ''}
                    </div>
                  </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    {c.totalBytes >= 10 * 1024 * 1024 && (
                      <span className="stat-label mono" title={sizeBreakdownTitle}>
                        B:{formatBytes(c.brainBytes)} · D:{formatBytes(c.dbBytes)}
                      </span>
                    )}
                    <span className="badge warning tabular" title={sizeBreakdownTitle}>
                      {formatBytes(c.totalBytes)}
                    </span>
                  </div>
                </div>

                {c.preview && (
                  <div className="stat-label truncate" style={{ maxWidth: '100%' }}>
                    {c.preview}
                  </div>
                )}

                <div className="toolbar">
                  <button
                    className="btn sm primary"
                    disabled={!c.hasTranscript || transcriptLoading}
                    onClick={() => openTranscript(c, 0, '')}
                  >
                    <Eye size={12} /> {c.hasTranscript ? 'Preview Transcript' : 'No transcript.jsonl'}
                  </button>
                  <button
                    className="btn sm"
                    onClick={() => onJumpToArtifacts(c.id, c.projectId)}
                  >
                    Artifacts ({c.artifactCount})
                  </button>
                  {onJumpToTree && (
                    <button
                      className="btn sm"
                      title="Inspect unified Antigravity folder tree for this conversation"
                      onClick={() => onJumpToTree('conversation', c.id)}
                    >
                      <FolderTree size={12} /> Tree
                    </button>
                  )}
                  {c.scheduledSidecarId && onJumpToScheduled && (
                    <button
                      className="btn sm"
                      title={`Inspect scheduled task ${c.scheduledSidecarId}`}
                      onClick={() => onJumpToScheduled(c.scheduledSidecarId!)}
                    >
                      <Clock size={12} /> Schedule
                    </button>
                  )}
                  {onExportConversationMarkdown && (
                    <button
                      className="btn sm"
                      disabled={busy}
                      title="Export conversation metadata & transcript to <vaultRoot>/exports/*.md"
                      onClick={() => void onExportConversationMarkdown(c.id)}
                    >
                      <FileDown size={12} /> Export .md
                    </button>
                  )}
                  {onExportForLlm && (
                    <button
                      className="btn sm"
                      disabled={busy}
                      title="Export this conversation into universal Markdown or JSON for any 3rd-party LLM"
                      onClick={() =>
                        setLlmExportModal({
                          sourceKind: 'conversation',
                          targetId: c.id,
                          label: c.title,
                        })
                      }
                    >
                      <Send size={12} /> Export for LLM
                    </button>
                  )}
                  {(c.childCount ?? 0) > 0 && (
                    <button
                      className="btn sm"
                      type="button"
                      title="Add all child subagent conversations of this chat to bulk selection"
                      onClick={() => selectSubagentsForParent(c.id)}
                    >
                      Select Subagents ({c.childCount})
                    </button>
                  )}
                  <button
                    className="btn sm"
                    disabled={busy}
                    onClick={() =>
                      setMoveModal({
                        conv: c,
                        targetProjectId: realProjects[0]?.id || projects[0]?.id || c.projectId,
                        mode: 'rebind_sqlite',
                        archiveOriginal: true,
                        deleteOriginal: false,
                        copyPlansAndScratch: true,
                      })
                    }
                  >
                    <FolderInput size={12} /> Move to Project
                  </button>
                  <button
                    className="btn sm"
                    disabled={busy}
                    onClick={() =>
                      setBackupModal({
                        kind: 'conversation',
                        targetId: c.id,
                        targetName: c.title,
                        format: 'zip',
                        includeWorkspace: false,
                        excludeHeavyBuildDirs: true,
                        outputDir: '',
                      })
                    }
                  >
                    <HardDriveDownload size={12} /> Backup
                  </button>
                  {canUpdateContext && onAttachContextToChat && (
                    <button
                      className="btn sm"
                      disabled={busy}
                      onClick={() => onAttachContextToChat(c)}
                    >
                      <MessageSquarePlus size={12} /> Attach Context
                    </button>
                  )}
                  <button
                    className="btn sm"
                    disabled={!lsConnected || busy}
                    onClick={() =>
                      setEditModal({ conv: c, title: c.title, tags: c.tags.join(', ') })
                    }
                  >
                    <Pencil size={12} /> Rename/Tag
                  </button>
                  <button
                    className="btn sm"
                    disabled={!lsConnected || busy}
                    onClick={() =>
                      onUpdateConversation(c.id, { pinned: !c.pinned })
                    }
                  >
                    <Pin size={12} /> {c.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button
                    className="btn sm"
                    disabled={!lsConnected || busy}
                    onClick={() =>
                      onUpdateConversation(c.id, { archived: !c.archived })
                    }
                  >
                    <Archive size={12} /> {c.archived ? 'Unarchive' : 'Archive'}
                  </button>
                  <button
                    className="btn sm"
                    disabled={!lsConnected || busy}
                    onClick={() =>
                      setForkModal({
                        conv: c,
                        targetProjectId: c.projectId,
                        newTitle: `Fork: ${c.title}`,
                        tags: ['forked', ...c.tags].join(', '),
                        copyPlans: true,
                      })
                    }
                  >
                    <GitFork size={12} /> Fork
                  </button>
                  <button
                    className="btn sm danger"
                    disabled={busy || c.runState === 'RUN_STATE_RUNNING'}
                    title={
                      c.runState === 'RUN_STATE_RUNNING'
                        ? 'Cannot delete an actively running conversation'
                        : lsConnected
                          ? 'Delete via ConversationService'
                          : 'Delete locally from SQLite and disk'
                    }
                    onClick={() =>
                      setDeleteModal({
                        conv: c,
                        confirmInput: '',
                        createBackupFirst: true,
                      })
                    }
                  >
                    <Trash2 size={12} /> Delete
                  </button>
                </div>
              </div>
            );
          })}
          {filteredConversations.length === 0 && (
            <div className="card">
              <div className="stat-label">No conversations match your filters.</div>
            </div>
          )}
        </div>
      </div>

      {/* New Project Modal */}
      {newProjectModal && (
        <div className="modal-backdrop" onClick={() => setNewProjectModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>
                <FolderPlus size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                Create New Antigravity Project
              </span>
              <button className="btn sm" onClick={() => setNewProjectModal(null)}>
                Cancel
              </button>
            </div>
            <label className="stat-label">Project Name</label>
            <input
              className="input"
              placeholder="e.g. HV Cell Tester"
              value={newProjectModal.name}
              onChange={(e) => {
                const nextName = e.target.value;
                setNewProjectModal({
                  ...newProjectModal,
                  name: nextName,
                  folderPath: newProjectModal.folderManuallyEdited
                    ? newProjectModal.folderPath
                    : joinChildPath(projectsRoot, nextName),
                });
              }}
            />
            <label className="stat-label">Target Workspace Folder Path</label>
            <input
              className="input mono"
              placeholder={joinChildPath(projectsRoot, 'MyProject')}
              value={newProjectModal.folderPath}
              onChange={(e) =>
                setNewProjectModal({
                  ...newProjectModal,
                  folderPath: e.target.value,
                  folderManuallyEdited: true,
                })
              }
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={newProjectModal.createFolderIfMissing}
                onChange={(e) =>
                  setNewProjectModal({
                    ...newProjectModal,
                    createFolderIfMissing: e.target.checked,
                  })
                }
              />
              Create folder on disk if it does not exist yet
            </label>
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              {isProtectedPathClient(newProjectModal.folderPath, projectsRoot) &&
                newProjectModal.folderPath.trim() && (
                  <span className="badge danger" style={{ marginRight: 'auto' }}>
                    Choose a subfolder inside {projectsRoot} (not the root itself)
                  </span>
                )}
              <button
                className="btn primary"
                disabled={
                  busy ||
                  !newProjectModal.name.trim() ||
                  !newProjectModal.folderPath.trim() ||
                  isProtectedPathClient(newProjectModal.folderPath, projectsRoot)
                }
                onClick={async () => {
                  await onCreateProject({
                    name: newProjectModal.name.trim(),
                    folderPath: newProjectModal.folderPath.trim(),
                    createFolderIfMissing: newProjectModal.createFolderIfMissing,
                  });
                  setNewProjectModal(null);
                }}
              >
                Create Project
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Move Conversation to Project Modal */}
      {moveModal && (
        <div className="modal-backdrop" onClick={() => setMoveModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Move Conversation to Project</span>
              <button className="btn sm" onClick={() => setMoveModal(null)}>
                Cancel
              </button>
            </div>
            <div className="stat-label">
              Conversation: <strong>{moveModal.conv.title}</strong> ({moveModal.conv.projectName})
            </div>
            <label className="stat-label">Target Project</label>
            <select
              className="select"
              value={moveModal.targetProjectId}
              onChange={(e) =>
                setMoveModal({ ...moveModal, targetProjectId: e.target.value })
              }
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.workspacePaths[0] || p.id})
                </option>
              ))}
            </select>
            <label className="stat-label">Move Mode</label>
            <select
              className="select"
              value={moveModal.mode}
              onChange={(e) =>
                setMoveModal({
                  ...moveModal,
                  mode: e.target.value as MoveConversationMode,
                })
              }
            >
              <option value="safe_rehome" disabled={!lsConnected && !canSendMessage}>
                Fork as New Chat in Target Project (Copies brain/ docs only — empty chat history{!lsConnected && canSendMessage ? ' via Side Panel' : ''})
              </option>
              <option value="rebind_sqlite">
                Move Existing Conversation (Keeps all chat messages &amp; UUID; updates SQLite &amp; trajectory metadata)
              </option>
            </select>
            {moveModal.mode === 'safe_rehome' ? (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={moveModal.copyPlansAndScratch}
                    onChange={(e) =>
                      setMoveModal({ ...moveModal, copyPlansAndScratch: e.target.checked })
                    }
                  />
                  Copy all Markdown plans, scratch/**, .user_uploaded/** &amp; recordings recursively
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    disabled={moveModal.deleteOriginal}
                    checked={moveModal.archiveOriginal && !moveModal.deleteOriginal}
                    onChange={(e) =>
                      setMoveModal({ ...moveModal, archiveOriginal: e.target.checked })
                    }
                  />
                  Archive original conversation after moving
                </label>
                {!lsConnected && canSendMessage && onRequestLiveMoveViaChat && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={moveModal.deleteOriginal}
                      onChange={(e) =>
                        setMoveModal({ ...moveModal, deleteOriginal: e.target.checked })
                      }
                    />
                    Permanently delete original conversation instead of archiving
                  </label>
                )}
              </>
            ) : (
              <div className="banner warning">
                Preserves all chat messages and UUID. Updates all summary DBs, raw_summary, and trajectory_metadata_blob (creating .bak backups). If Antigravity is running, note that an open Antigravity session may cache the old project until closed/re-applied.
              </div>
            )}
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              {moveModal.mode === 'safe_rehome' && !lsConnected && canSendMessage && onRequestLiveMoveViaChat ? (
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={async () => {
                    const targetProj = projects.find((p) => p.id === moveModal.targetProjectId);
                    if (!targetProj) return;
                    await onRequestLiveMoveViaChat({
                      convs: [moveModal.conv],
                      targetProject: targetProj,
                      copyPlansAndScratch: moveModal.copyPlansAndScratch,
                      archiveOriginal: moveModal.archiveOriginal,
                      deleteOriginal: moveModal.deleteOriginal,
                    });
                    setMoveModal(null);
                  }}
                >
                  Move via Live Chat Agent (Recommended)
                </button>
              ) : (
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={async () => {
                    await onMoveConversation({
                      conversationId: moveModal.conv.id,
                      targetProjectId: moveModal.targetProjectId,
                      mode: moveModal.mode,
                      archiveOriginal: moveModal.archiveOriginal,
                      copyPlansAndScratch: moveModal.copyPlansAndScratch,
                    });
                    setSelectedProjectId(moveModal.targetProjectId);
                    setMoveModal(null);
                  }}
                >
                  Move Conversation
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Migrate Project Folder Modal */}
      {migrateModal && (
        <div className="modal-backdrop" onClick={() => setMigrateModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Migrate Project Folder Intact</span>
              <button className="btn sm" onClick={() => setMigrateModal(null)}>
                Cancel
              </button>
            </div>
            {migrateModal.project.workspacePaths.length > 1 ? (
              <>
                <label className="stat-label">Source Folder to Migrate</label>
                <select
                  className="select mono"
                  value={migrateModal.sourceFolderPath}
                  onChange={(e) => {
                    const nextSrc = e.target.value;
                    const segs = nextSrc.replace(/[\\/]+$/, '').split(/[\\/]/);
                    const folderName = segs[segs.length - 1] || migrateModal.project.name;
                    setMigrateModal({
                      ...migrateModal,
                      sourceFolderPath: nextSrc,
                      targetFolderPath: joinChildPath(projectsRoot, folderName),
                    });
                  }}
                >
                  {migrateModal.project.workspacePaths.map((wp, idx) => (
                    <option key={wp} value={wp}>
                      {idx === 0 ? '[Primary] ' : ''}
                      {wp}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <div className="stat-label mono">
                From: {migrateModal.sourceFolderPath}
              </div>
            )}
            <label className="stat-label">Target Destination Folder (new or empty dir)</label>
            <input
              className="input mono"
              placeholder={joinChildPath(projectsRoot, migrateModal.project.name)}
              value={migrateModal.targetFolderPath}
              onChange={(e) =>
                setMigrateModal({ ...migrateModal, targetFolderPath: e.target.value })
              }
            />
            <label className="stat-label">Project Display Name (optional rename)</label>
            <input
              className="input"
              value={migrateModal.newName}
              onChange={(e) =>
                setMigrateModal({ ...migrateModal, newName: e.target.value })
              }
            />
            <label className="stat-label">Source Folder Handling (after SHA-256 verification)</label>
            <select
              className="select"
              value={migrateModal.sourceMode}
              onChange={(e) =>
                setMigrateModal({
                  ...migrateModal,
                  sourceMode: e.target.value as MigrateSourceMode,
                })
              }
            >
              <option value="keep_source">Keep Original Source Folder (Safest)</option>
              <option value="leave_junction">Replace Source with NTFS Junction → Target</option>
              <option value="delete_source">Delete Original Source Folder After Verify</option>
            </select>
            <div className="stat-label">
              Preserves .git, .agents, hidden files, empty folders, timestamps, .agents/skills/* NTFS Junctions, and syncs all project workspace_uris in conversation_summaries.db.
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                disabled={busy || !migrateModal.targetFolderPath.trim()}
                onClick={async () => {
                  await onMigrateProject({
                    projectId: migrateModal.project.id,
                    sourceFolderPath: migrateModal.sourceFolderPath,
                    targetFolderPath: migrateModal.targetFolderPath.trim(),
                    sourceMode: migrateModal.sourceMode,
                    newName:
                      migrateModal.newName.trim() &&
                      migrateModal.newName.trim() !== migrateModal.project.name
                        ? migrateModal.newName.trim()
                        : undefined,
                  });
                  setMigrateModal(null);
                }}
              >
                Migrate Project
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Project Modal (with Fast In-Place Folder Rename & Migration) */}
      {editProjectModal && (() => {
        const curPath = editProjectModal.sourceFolderPath || editProjectModal.project.workspacePaths[0] || '';
        const targetTrimmed = editProjectModal.targetFolderPath.trim();
        const cleanExact = (p: string) => p.trim().replace(/[\\/]+$/, '');
        const pathChanged =
          Boolean(targetTrimmed) && cleanExact(targetTrimmed) !== cleanExact(curPath);
        const parentBase = curPath ? getParentDir(curPath) : projectsRoot;

        return (
          <div className="modal-backdrop" onClick={() => setEditProjectModal(null)}>
            <div className="modal-box" onClick={(e) => e.stopPropagation()}>
              <div className="card-header">
                <span>Rename Project</span>
                <button className="btn sm" onClick={() => setEditProjectModal(null)}>
                  Cancel
                </button>
              </div>
              <label className="stat-label">Project Name</label>
              <input
                className="input"
                value={editProjectModal.name}
                onChange={(e) => {
                  const nextName = e.target.value;
                  setEditProjectModal({
                    ...editProjectModal,
                    name: nextName,
                    targetFolderPath: editProjectModal.renameFolderWithName
                      ? joinChildPath(parentBase, nextName)
                      : editProjectModal.targetFolderPath,
                  });
                }}
              />
              {editProjectModal.project.workspacePaths.length > 1 && (
                <>
                  <label className="stat-label">Target Project Folder to Edit / Rename</label>
                  <select
                    className="select mono"
                    value={curPath}
                    onChange={(e) => {
                      const nextSrc = e.target.value;
                      setEditProjectModal({
                        ...editProjectModal,
                        sourceFolderPath: nextSrc,
                        targetFolderPath: nextSrc,
                        renameFolderWithName: false,
                      });
                    }}
                  >
                    {editProjectModal.project.workspacePaths.map((wp, idx) => (
                      <option key={wp} value={wp}>
                        {idx === 0 ? '[Primary] ' : ''}
                        {wp}
                      </option>
                    ))}
                  </select>
                </>
              )}
              {curPath && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={editProjectModal.renameFolderWithName}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setEditProjectModal({
                        ...editProjectModal,
                        renameFolderWithName: checked,
                        pathChangeMode: checked ? 'rename' : editProjectModal.pathChangeMode,
                        targetFolderPath: checked
                          ? joinChildPath(parentBase, editProjectModal.name)
                          : curPath,
                      });
                    }}
                  />
                  Also rename selected folder on disk to match new project name
                </label>
              )}
              <label className="stat-label">Workspace Folder Path (editable)</label>
              <input
                className="input mono"
                value={editProjectModal.targetFolderPath}
                onChange={(e) =>
                  setEditProjectModal({
                    ...editProjectModal,
                    targetFolderPath: e.target.value,
                    renameFolderWithName: false,
                  })
                }
              />

              {pathChanged && (
                <div className="card" style={{ padding: 10 }}>
                  <div className="badge info">Folder Path Changed — Action Mode</div>
                  <label className="stat-label">Action for changed path</label>
                  <select
                    className="select"
                    value={editProjectModal.pathChangeMode}
                    onChange={(e) =>
                      setEditProjectModal({
                        ...editProjectModal,
                        pathChangeMode: e.target.value as 'rename' | 'migrate' | 'rebind_only',
                      })
                    }
                  >
                    <option value="rename">
                      Rename / move folder in-place (fast OS rename + sync DB &amp; protobuf)
                    </option>
                    <option value="migrate">
                      Copy &amp; verify contents to new path (supports keeping old folder / junction)
                    </option>
                    <option value="rebind_only">
                      Rebind path only (folder already renamed manually on disk)
                    </option>
                  </select>
                  {editProjectModal.pathChangeMode === 'migrate' && (
                    <>
                      <label className="stat-label">Source Folder Handling</label>
                      <select
                        className="select"
                        value={editProjectModal.sourceMode}
                        onChange={(e) =>
                          setEditProjectModal({
                            ...editProjectModal,
                            sourceMode: e.target.value as MigrateSourceMode,
                          })
                        }
                      >
                        <option value="keep_source">Keep Original Source Folder (Safest)</option>
                        <option value="leave_junction">
                          Replace Source with NTFS Junction → Target
                        </option>
                        <option value="delete_source">
                          Delete Original Source Folder After Verify
                        </option>
                      </select>
                    </>
                  )}
                </div>
              )}

              <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn primary"
                  disabled={
                    busy ||
                    !editProjectModal.name.trim() ||
                    (pathChanged && isProtectedPathClient(targetTrimmed, projectsRoot))
                  }
                  onClick={async () => {
                    await onRenameUpdateProject({
                      projectId: editProjectModal.project.id,
                      name: editProjectModal.name.trim(),
                      sourceFolderPath: curPath || undefined,
                      targetFolderPath: pathChanged ? targetTrimmed : undefined,
                      pathChangeMode: pathChanged ? editProjectModal.pathChangeMode : undefined,
                      sourceMode:
                        pathChanged && editProjectModal.pathChangeMode === 'migrate'
                          ? editProjectModal.sourceMode
                          : undefined,
                    });
                    setEditProjectModal(null);
                  }}
                >
                  {pathChanged
                    ? editProjectModal.pathChangeMode === 'rename'
                      ? 'Save & Rename Folder'
                      : editProjectModal.pathChangeMode === 'migrate'
                        ? 'Save & Migrate Folder'
                        : 'Save & Rebind Path'
                    : 'Save Project Name'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Add Folder to Project Modal */}
      {addFolderModal && (() => {
        const attachedLower = new Set(
          addFolderModal.project.workspacePaths.map((p) => normalizePathCmp(p)),
        );
        const quickSuggestions = Array.from(
          new Set([
            ...unregisteredFolders.map((u) => u.fullPath),
            ...(workspaceBookmarks ?? []),
          ]),
        )
          .filter((p) => p && !attachedLower.has(normalizePathCmp(p)))
          .slice(0, 8);
        const candidateTrimmed = addFolderModal.folderPath.trim();
        const isDuplicate = Boolean(
          candidateTrimmed && attachedLower.has(normalizePathCmp(candidateTrimmed)),
        );
        const isProtected = Boolean(
          candidateTrimmed && isProtectedPathClient(candidateTrimmed, projectsRoot),
        );

        return (
          <div className="modal-backdrop" onClick={() => setAddFolderModal(null)}>
            <div className="modal-box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
              <div className="card-header">
                <span>Add Folder to {addFolderModal.project.name}</span>
                <button className="btn sm" onClick={() => setAddFolderModal(null)}>
                  Cancel
                </button>
              </div>
              <div className="banner info" style={{ justifyContent: 'flex-start' }}>
                <span>
                  Attaches an additional workspace folder to{' '}
                  <code>~/.gemini/config/projects/{addFolderModal.project.id}.json</code>{' '}
                  (matching Antigravity&apos;s native <strong>+ Add Folder</strong> setting).
                </span>
              </div>
              <label className="stat-label">Folder Path</label>
              <input
                className="input mono"
                placeholder={joinChildPath(projectsRoot, 'additional-folder')}
                value={addFolderModal.folderPath}
                onChange={(e) =>
                  setAddFolderModal({ ...addFolderModal, folderPath: e.target.value })
                }
              />
              {isDuplicate && (
                <div className="stat-label" style={{ color: 'var(--fg-warning)' }}>
                  This folder is already attached to {addFolderModal.project.name}.
                </div>
              )}
              {isProtected && (
                <div className="stat-label" style={{ color: 'var(--fg-danger)' }}>
                  Protected root folders (drive roots or projects root) cannot be attached.
                </div>
              )}
              {quickSuggestions.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span className="stat-label">Quick-pick Unregistered / Bookmarked Folders</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {quickSuggestions.map((sp) => {
                      const segs = sp.replace(/[\\/]+$/, '').split(/[\\/]/);
                      const shortName = segs[segs.length - 1] || sp;
                      return (
                        <button
                          key={sp}
                          type="button"
                          className="btn sm"
                          title={sp}
                          onClick={() =>
                            setAddFolderModal({ ...addFolderModal, folderPath: sp })
                          }
                        >
                          <Folder size={11} /> {shortName}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={addFolderModal.createFolderIfMissing}
                  onChange={(e) =>
                    setAddFolderModal({
                      ...addFolderModal,
                      createFolderIfMissing: e.target.checked,
                    })
                  }
                />
                Create folder on disk if it does not exist yet
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={addFolderModal.makePrimary}
                  onChange={(e) =>
                    setAddFolderModal({
                      ...addFolderModal,
                      makePrimary: e.target.checked,
                    })
                  }
                />
                Set as Primary folder (index 0 — used for .artifacts/ sync)
              </label>
              <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn primary"
                  disabled={busy || !candidateTrimmed || isDuplicate || isProtected || !onAddProjectFolder}
                  onClick={async () => {
                    if (!onAddProjectFolder) return;
                    try {
                      await onAddProjectFolder({
                        projectId: addFolderModal.project.id,
                        folderPath: candidateTrimmed,
                        createFolderIfMissing: addFolderModal.createFolderIfMissing,
                        makePrimary: addFolderModal.makePrimary,
                      });
                      setAddFolderModal(null);
                    } catch {
                      // error toast already surfaced by App
                    }
                  }}
                >
                  <FolderPlus size={12} /> Attach Folder
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Unlink Folder Confirmation Modal */}
      {unlinkFolderModal && (
        <div className="modal-backdrop" onClick={() => setUnlinkFolderModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="card-header">
              <span>Unlink Folder from {unlinkFolderModal.project.name}</span>
              <button className="btn sm" onClick={() => setUnlinkFolderModal(null)}>
                Cancel
              </button>
            </div>
            <div className="banner info" style={{ justifyContent: 'flex-start' }}>
              <span>
                This only removes the folder reference from{' '}
                <code>~/.gemini/config/projects/{unlinkFolderModal.project.id}.json</code>.{' '}
                <strong>No files or directories on disk will be deleted.</strong>
              </span>
            </div>
            <div className="stat-label mono" style={{ wordBreak: 'break-all' }}>
              {unlinkFolderModal.folderPath}
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn danger"
                disabled={busy || !onRemoveProjectFolder}
                onClick={async () => {
                  if (!onRemoveProjectFolder) return;
                  try {
                    await onRemoveProjectFolder({
                      projectId: unlinkFolderModal.project.id,
                      folderPath: unlinkFolderModal.folderPath,
                    });
                    setUnlinkFolderModal(null);
                  } catch {
                    // error toast already surfaced by App
                  }
                }}
              >
                <X size={12} /> Unlink Folder
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Empty Project Confirmation Modal */}
      {deleteProjectModal && (() => {
        const wsPaths = deleteProjectModal.project.workspacePaths;
        const wsPath = wsPaths[0] || '';
        const isMultiFolder = wsPaths.length > 1;
        const folderProtected = !wsPath || isMultiFolder || isProtectedPathClient(wsPath, projectsRoot);
        return (
          <div className="modal-backdrop" onClick={() => setDeleteProjectModal(null)}>
            <div className="modal-box" onClick={(e) => e.stopPropagation()}>
              <div className="card-header">
                <span>Delete Project: {deleteProjectModal.project.name}</span>
                <button className="btn sm" onClick={() => setDeleteProjectModal(null)}>
                  Cancel
                </button>
              </div>
              <div className="banner warning" style={{ justifyContent: 'flex-start' }}>
                <span>
                  This project has 0 real conversations
                  {getGarbageStubCount(deleteProjectModal.project) > 0
                    ? ` (${getGarbageStubCount(deleteProjectModal.project)} empty 0 B garbage stub(s) will also be cleaned automatically)`
                    : ''}. By default, only its <code>~/.gemini/config/projects/</code> registration is removed and files on disk remain untouched.
                </span>
              </div>
              {wsPath && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    disabled={folderProtected}
                    checked={!folderProtected && deleteProjectModal.deleteFolderFromDisk}
                    onChange={(e) =>
                      setDeleteProjectModal({
                        ...deleteProjectModal,
                        deleteFolderFromDisk: e.target.checked,
                      })
                    }
                  />
                  Also delete workspace folder from disk ({wsPath})
                </label>
              )}
              {isMultiFolder && (
                <div className="stat-label">
                  Disk deletion disabled for multi-folder projects ({wsPaths.length} folders attached). Unlink extra folders first or delete the registration only.
                </div>
              )}
              {!isMultiFolder && folderProtected && wsPath && (
                <div className="stat-label">
                  Disk deletion disabled: folder is protected ({wsPath}).
                </div>
              )}
              <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={async () => {
                    const targetId = deleteProjectModal.project.id;
                    await onDeleteProject({
                      projectId: targetId,
                      deleteFolderFromDisk:
                        !folderProtected && deleteProjectModal.deleteFolderFromDisk,
                    });
                    if (selectedProjectId === targetId) {
                      setSelectedProjectId('ALL');
                    }
                    setDeleteProjectModal(null);
                  }}
                >
                  Delete Project
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Bulk Delete Empty Projects Modal */}
      {deleteEmptyModal && (() => {
        const selectedCount = deletableEmptyProjects.filter((p) =>
          deleteEmptyModal.selectedIds.has(p.id),
        ).length;
        return (
          <div className="modal-backdrop" onClick={() => setDeleteEmptyModal(null)}>
            <div className="modal-box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
              <div className="card-header">
                <span>Delete Empty Projects ({selectedCount} selected)</span>
                <button className="btn sm" onClick={() => setDeleteEmptyModal(null)}>
                  Cancel
                </button>
              </div>
              <div className="banner warning">
                Removes ~/.gemini/config/projects/ registrations for selected 0-conversation projects. Built-in and sidecar projects are excluded.
              </div>
              <div className="toolbar" style={{ justifyContent: 'space-between' }}>
                <span className="stat-label">
                  {deletableEmptyProjects.length} empty project(s) available
                </span>
                <div className="toolbar">
                  <button
                    className="btn sm"
                    type="button"
                    onClick={() =>
                      setDeleteEmptyModal({
                        ...deleteEmptyModal,
                        selectedIds: new Set(deletableEmptyProjects.map((p) => p.id)),
                      })
                    }
                  >
                    Select All
                  </button>
                  <button
                    className="btn sm"
                    type="button"
                    onClick={() =>
                      setDeleteEmptyModal({
                        ...deleteEmptyModal,
                        selectedIds: new Set(),
                      })
                    }
                  >
                    Select None
                  </button>
                </div>
              </div>
              <div
                className="list-stack"
                style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 4, padding: 6 }}
              >
                {deletableEmptyProjects.map((p) => {
                  const checked = deleteEmptyModal.selectedIds.has(p.id);
                  return (
                    <label
                      key={p.id}
                      className="list-row"
                      style={{ cursor: 'pointer', gap: 8, padding: '4px 6px' }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const next = new Set(deleteEmptyModal.selectedIds);
                          if (e.target.checked) next.add(p.id);
                          else next.delete(p.id);
                          setDeleteEmptyModal({ ...deleteEmptyModal, selectedIds: next });
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="truncate" style={{ fontWeight: 600 }}>{p.name}</div>
                        <div className="stat-label mono truncate">
                          {p.workspacePaths[0] || 'No workspace folder'}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={deleteEmptyModal.deleteEmptyFoldersFromDisk}
                  onChange={(e) =>
                    setDeleteEmptyModal({
                      ...deleteEmptyModal,
                      deleteEmptyFoldersFromDisk: e.target.checked,
                    })
                  }
                />
                Also delete workspace folders from disk (only if empty &amp; not protected)
              </label>
              <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="btn danger"
                  disabled={busy || selectedCount === 0}
                  onClick={async () => {
                    const ids = deletableEmptyProjects
                      .filter((p) => deleteEmptyModal.selectedIds.has(p.id))
                      .map((p) => p.id);
                    await onDeleteEmptyProjects({
                      projectIds: ids,
                      deleteEmptyFoldersFromDisk: deleteEmptyModal.deleteEmptyFoldersFromDisk,
                    });
                    if (ids.includes(selectedProjectId)) {
                      setSelectedProjectId('ALL');
                    }
                    setDeleteEmptyModal(null);
                  }}
                >
                  Delete Selected ({selectedCount})
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Backup Conversation / Project Modal */}
      {backupModal && (
        <div className="modal-backdrop" onClick={() => setBackupModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>
                Backup {backupModal.kind === 'project' ? 'Project' : 'Conversation'}
              </span>
              <button className="btn sm" onClick={() => setBackupModal(null)}>
                Cancel
              </button>
            </div>
            <div className="stat-label">
              Target: <strong>{backupModal.targetName}</strong>
            </div>
            <label className="stat-label">Archive Format</label>
            <select
              className="select"
              value={backupModal.format}
              onChange={(e) =>
                setBackupModal({ ...backupModal, format: e.target.value as BackupFormat })
              }
            >
              <option value="zip">.zip (Windows bsdtar)</option>
              <option value="tar.gz">.tar.gz (Gzipped Tarball)</option>
            </select>
            <label className="stat-label">Output Directory (optional override)</label>
            <input
              className="input mono"
              placeholder={backupRoot}
              value={backupModal.outputDir}
              onChange={(e) =>
                setBackupModal({ ...backupModal, outputDir: e.target.value })
              }
            />
            {backupModal.kind === 'project' && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={backupModal.includeWorkspace}
                    onChange={(e) =>
                      setBackupModal({
                        ...backupModal,
                        includeWorkspace: e.target.checked,
                      })
                    }
                  />
                  Include full project workspace folder(s)
                  {(() => {
                    const targetProj = projects.find((p) => p.id === backupModal.targetId);
                    return targetProj && targetProj.workspacePaths.length > 1
                      ? ` (${targetProj.workspacePaths.length} folders)`
                      : '';
                  })()}
                </label>
                {backupModal.includeWorkspace && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={backupModal.excludeHeavyBuildDirs}
                      onChange={(e) =>
                        setBackupModal({
                          ...backupModal,
                          excludeHeavyBuildDirs: e.target.checked,
                        })
                      }
                    />
                    Exclude heavy build/dependency folders (node_modules, .venv, dist, target)
                  </label>
                )}
              </>
            )}
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  const out = backupModal.outputDir.trim() || undefined;
                  if (backupModal.kind === 'conversation') {
                    await onBackupConversation({
                      conversationId: backupModal.targetId,
                      format: backupModal.format,
                      outputDir: out,
                    });
                  } else {
                    await onBackupProject({
                      projectId: backupModal.targetId,
                      format: backupModal.format,
                      includeWorkspace: backupModal.includeWorkspace,
                      excludeHeavyBuildDirs: backupModal.excludeHeavyBuildDirs,
                      outputDir: out,
                    });
                  }
                  setBackupModal(null);
                }}
              >
                Create Compressed Backup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Backups History & Default Folder Modal */}
      {showBackupsModal && (
        <div className="modal-backdrop" onClick={() => setShowBackupsModal(false)}>
          <div
            className="modal-box"
            style={{ maxWidth: 720 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-header">
              <span>Compressed Backups ({backups.length})</span>
              <button className="btn sm" onClick={() => setShowBackupsModal(false)}>
                Close
              </button>
            </div>
            <div className="list-row" style={{ padding: '6px 8px' }}>
              <span className="stat-label mono truncate" style={{ flex: 1 }}>
                Default Backups Root: {backupRoot}
              </span>
              <button
                className="btn sm"
                onClick={() => {
                  setShowBackupsModal(false);
                  onOpenConfig();
                }}
              >
                <Settings size={11} /> Configure
              </button>
            </div>
            <div className="list-stack">
              {backups.map((b) => (
                <div key={b.id} className="list-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>{b.targetName}</strong>
                      <span className="badge info">{b.kind}</span>
                      <span className="badge">{b.format}</span>
                      {b.includesWorkspace && <span className="badge success">+Workspace</span>}
                      {!b.fileStillExists && <span className="badge danger">Missing on Disk</span>}
                    </div>
                    <div className="stat-label mono truncate">{b.archivePath}</div>
                    <div className="stat-label mono">
                      {b.itemCount} files &middot; SHA-256: {b.sha256.slice(0, 12)}... &middot;{' '}
                      {formatTimeAgo(b.createdAt)}
                    </div>
                  </div>
                  <div className="toolbar">
                    <span className="badge warning tabular">{formatBytes(b.bytes)}</span>
                    {onExportForLlm && b.fileStillExists && (
                      <button
                        className="btn sm primary"
                        disabled={busy}
                        title="Export this backup archive into universal Markdown or JSON for any 3rd-party LLM"
                        onClick={() => {
                          setShowBackupsModal(false);
                          setLlmExportModal({
                            sourceKind: 'backup_archive',
                            sourceFilePath: b.archivePath,
                            label: b.targetName,
                          });
                        }}
                      >
                        <Send size={11} /> Export for LLM
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {backups.length === 0 && (
                <div className="stat-label">No compressed backups created yet.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Transcript Preview Modal */}
      {transcriptConv && (
        <div className="modal-backdrop" onClick={() => setTranscriptConv(null)}>
          <div
            className="modal-box"
            style={{ maxWidth: 760 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="card-header">
              <span className="truncate">Transcript: {transcriptConv.title}</span>
              <button className="btn sm" onClick={() => setTranscriptConv(null)}>
                Close
              </button>
            </div>
            <div className="toolbar">
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="Filter transcript steps..."
                value={transcriptQuery}
                onChange={(e) => setTranscriptQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void openTranscript(transcriptConv, 0, transcriptQuery);
                  }
                }}
              />
              <select
                className="select"
                value={transcriptRoleFilter}
                onChange={(e) => setTranscriptRoleFilter(e.target.value)}
              >
                <option value="ALL">All Roles</option>
                <option value="USER">USER</option>
                <option value="MODEL">MODEL</option>
              </select>
              <button
                className="btn sm primary"
                disabled={transcriptLoading}
                onClick={() => openTranscript(transcriptConv, 0, transcriptQuery)}
              >
                Search
              </button>
              {transcript && transcript.totalLines > transcript.limit && (
                <button
                  className="btn sm"
                  disabled={transcriptLoading}
                  onClick={() =>
                    openTranscript(
                      transcriptConv,
                      Math.max(0, transcript.totalLines - transcript.limit),
                      transcriptQuery,
                    )
                  }
                >
                  Jump to Latest
                </button>
              )}
            </div>
            {transcriptLoading && <div className="stat-label">Loading transcript.jsonl...</div>}
            {transcript && !transcriptLoading && (
              <>
                <div className="stat-label mono">
                  Showing {transcript.offset + 1}–
                  {Math.min(transcript.offset + transcript.steps.length, transcript.totalLines)} of{' '}
                  {transcript.totalLines} matching steps
                </div>
                <div className="list-stack">
                  {transcript.steps
                    .filter(
                      (s) =>
                        transcriptRoleFilter === 'ALL' ||
                        s.source.toUpperCase() === transcriptRoleFilter,
                    )
                    .map((s) => (
                    <div key={`${s.stepIndex}-${s.createdAt}`} className="transcript-step">
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                        <span className="badge info">
                          #{s.stepIndex} &middot; {s.source} &middot; {s.type}
                        </span>
                        <span className="stat-label mono">{s.createdAt || ''}</span>
                      </div>
                      {s.content && <pre className="transcript-content">{s.content}</pre>}
                      {s.toolCalls.length > 0 && (
                        <div className="stat-label mono">
                          Tools: {s.toolCalls.map((t) => `${t.name}(${t.argsPreview})`).join(', ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="toolbar" style={{ justifyContent: 'space-between' }}>
                  <button
                    className="btn sm"
                    disabled={transcript.offset <= 0 || transcriptLoading}
                    onClick={() =>
                      openTranscript(
                        transcriptConv,
                        Math.max(0, transcript.offset - transcript.limit),
                        transcriptQuery,
                      )
                    }
                  >
                    Previous
                  </button>
                  <button
                    className="btn sm"
                    disabled={
                      transcript.offset + transcript.limit >= transcript.totalLines ||
                      transcriptLoading
                    }
                    onClick={() =>
                      openTranscript(
                        transcriptConv,
                        transcript.offset + transcript.limit,
                        transcriptQuery,
                      )
                    }
                  >
                    Next
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Rename / Tag Modal */}
      {editModal && (
        <div className="modal-backdrop" onClick={() => setEditModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Rename &amp; Tag Conversation</span>
              <button className="btn sm" onClick={() => setEditModal(null)}>
                Cancel
              </button>
            </div>
            <label className="stat-label">Title</label>
            <input
              className="input"
              value={editModal.title}
              onChange={(e) => setEditModal({ ...editModal, title: e.target.value })}
            />
            <label className="stat-label">Tags (comma-separated)</label>
            <input
              className="input"
              value={editModal.tags}
              onChange={(e) => setEditModal({ ...editModal, tags: e.target.value })}
            />
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  const tags = editModal.tags
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  await onUpdateConversation(editModal.conv.id, {
                    title: editModal.title.trim(),
                    tags,
                  });
                  setEditModal(null);
                }}
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fork Modal */}
      {forkModal && (
        <div className="modal-backdrop" onClick={() => setForkModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Fork Conversation Across Projects</span>
              <button className="btn sm" onClick={() => setForkModal(null)}>
                Cancel
              </button>
            </div>
            <div className="stat-label mono">Source: {forkModal.conv.id}</div>
            <label className="stat-label">Target Project</label>
            <select
              className="select"
              value={forkModal.targetProjectId}
              onChange={(e) => setForkModal({ ...forkModal, targetProjectId: e.target.value })}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.workspacePaths[0] || p.id})
                </option>
              ))}
            </select>
            <label className="stat-label">New Conversation Title</label>
            <input
              className="input"
              value={forkModal.newTitle}
              onChange={(e) => setForkModal({ ...forkModal, newTitle: e.target.value })}
            />
            <label className="stat-label">Tags (comma-separated)</label>
            <input
              className="input"
              value={forkModal.tags}
              onChange={(e) => setForkModal({ ...forkModal, tags: e.target.value })}
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={forkModal.copyPlans}
                onChange={(e) => setForkModal({ ...forkModal, copyPlans: e.target.checked })}
              />
              Also copy all Markdown plans, scratch/** &amp; recordings into new brain/ folder
            </label>
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  const tags = forkModal.tags
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  await onForkConversation({
                    sourceConversationId: forkModal.conv.id,
                    targetProjectId: forkModal.targetProjectId,
                    newTitle: forkModal.newTitle,
                    tags,
                    copyPlansAndScratch: forkModal.copyPlans,
                  });
                  setForkModal(null);
                }}
              >
                Create Forked Conversation
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteModal && (
        <div className="modal-backdrop" onClick={() => setDeleteModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Confirm Permanent Deletion</span>
              <button className="btn sm" onClick={() => setDeleteModal(null)}>
                Cancel
              </button>
            </div>
            <div className="banner danger">
              {lsConnected && deleteModal.conv.source !== 'orphan'
                ? 'This permanently deletes the conversation via ConversationService.DeleteConversation.'
                : 'Live ConversationService is unavailable in this MCP subprocess: deleting locally removes SQLite rows + disk files now, but Antigravity\'s running summary cache (agyhub_summaries_proto.pb) will restore an empty "Ghost" entry on restart unless deleted via the Side Panel (+) chat agent or Antigravity\'s sidebar (... → Delete).'}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={deleteModal.createBackupFirst}
                onChange={(e) =>
                  setDeleteModal({
                    ...deleteModal,
                    createBackupFirst: e.target.checked,
                  })
                }
              />
              Create compressed .zip backup before deleting (recommended)
            </label>
            <div className="toolbar" style={{ justifyContent: 'space-between' }}>
              <span className="stat-label">
                Type <span className="mono">{deleteModal.conv.id}</span> to confirm:
              </span>
              <button
                className="btn sm"
                type="button"
                onClick={() =>
                  setDeleteModal({
                    ...deleteModal,
                    confirmInput: deleteModal.conv.id,
                  })
                }
              >
                Fill ID
              </button>
            </div>
            <input
              className="input mono"
              value={deleteModal.confirmInput}
              onChange={(e) =>
                setDeleteModal({ ...deleteModal, confirmInput: e.target.value })
              }
            />
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              {!lsConnected && canSendMessage && onRequestLiveDeleteViaChat && (
                <button
                  className="btn primary"
                  disabled={busy || deleteModal.confirmInput.trim() !== deleteModal.conv.id}
                  onClick={async () => {
                    await onRequestLiveDeleteViaChat(
                      deleteModal.conv,
                      deleteModal.createBackupFirst,
                    );
                    setDeleteModal(null);
                  }}
                >
                  Delete via Live Chat Agent (Recommended)
                </button>
              )}
              <button
                className="btn danger"
                disabled={busy || deleteModal.confirmInput.trim() !== deleteModal.conv.id}
                onClick={async () => {
                  await onDeleteConversation(
                    deleteModal.conv.id,
                    deleteModal.confirmInput.trim(),
                    deleteModal.createBackupFirst,
                  );
                  setDeleteModal(null);
                }}
              >
                {lsConnected && deleteModal.conv.source !== 'orphan'
                  ? 'Delete Permanently'
                  : 'Delete Local Files'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Delete Modal */}
      {bulkDeleteModal && (() => {
        const expectedPhrase = `DELETE ${selectedUniqueConvs.length}`;
        const runningCount = selectedUniqueConvs.filter(
          (c) => c.runState === 'RUN_STATE_RUNNING',
        ).length;
        const confirmed = bulkDeleteModal.confirmInput.trim() === expectedPhrase;

        return (
          <div className="modal-backdrop" onClick={() => setBulkDeleteModal(null)}>
            <div
              className="modal-box"
              style={{ maxWidth: 640 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="card-header">
                <span>Bulk Delete {selectedUniqueConvs.length} Unique Conversations</span>
                <button className="btn sm" onClick={() => setBulkDeleteModal(null)}>
                  Cancel
                </button>
              </div>
              <div className="banner danger">
                {lsConnected
                  ? 'Permanently deletes all selected idle conversations via ConversationService.'
                  : 'Live ConversationService is unavailable in this MCP subprocess: local deletion removes SQLite rows (with .bak) and disk files now, while Antigravity\'s running summary cache may restore empty Ghost entries on restart unless deleted via the Side Panel (+) chat agent.'}
              </div>
              {runningCount > 0 && (
                <div className="banner warning">
                  {runningCount} actively running (RUN_STATE_RUNNING) conversation(s) will be skipped automatically.
                </div>
              )}
              <div
                className="list-stack"
                style={{ maxHeight: 180, overflow: 'auto', padding: 4 }}
              >
                {selectedUniqueConvs.map((c) => (
                  <div key={c.id} className="list-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="truncate" style={{ fontWeight: 600 }}>
                        {c.title}
                      </div>
                      <div className="stat-label mono truncate">{c.id}</div>
                    </div>
                    <span className="badge warning tabular">{formatBytes(c.totalBytes)}</span>
                  </div>
                ))}
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={bulkDeleteModal.createBackupFirst}
                  onChange={(e) =>
                    setBulkDeleteModal({
                      ...bulkDeleteModal,
                      createBackupFirst: e.target.checked,
                    })
                  }
                />
                Create compressed .zip backups before deleting (recommended &middot;{' '}
                {formatBytes(selectedTotalBytes)})
              </label>
              <div className="stat-label">
                Type <span className="mono">{expectedPhrase}</span> to confirm:
              </div>
              <input
                className="input mono"
                placeholder={expectedPhrase}
                value={bulkDeleteModal.confirmInput}
                onChange={(e) =>
                  setBulkDeleteModal({ ...bulkDeleteModal, confirmInput: e.target.value })
                }
              />
              <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                {!lsConnected && canSendMessage && onRequestBulkLiveDeleteViaChat && (
                  <button
                    className="btn primary"
                    disabled={busy || !confirmed || selectedUniqueConvs.length === 0}
                    onClick={async () => {
                      await onRequestBulkLiveDeleteViaChat(
                        selectedUniqueConvs,
                        bulkDeleteModal.createBackupFirst,
                      );
                      setSelectedConvIds(new Set());
                      setBulkDeleteModal(null);
                    }}
                  >
                    Delete All via Live Chat Agent (Recommended)
                  </button>
                )}
                <button
                  className="btn danger"
                  disabled={busy || !confirmed || selectedUniqueConvs.length === 0}
                  onClick={async () => {
                    await onBulkDeleteConversations(
                      selectedUniqueConvs.map((c) => c.id),
                      bulkDeleteModal.confirmInput.trim(),
                      bulkDeleteModal.createBackupFirst,
                    );
                    setSelectedConvIds(new Set());
                    setBulkDeleteModal(null);
                  }}
                >
                  {lsConnected ? 'Bulk Delete Permanently' : 'Bulk Delete Local Files'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Bulk Move Modal */}
      {bulkMoveModal && (
        <div className="modal-backdrop" onClick={() => setBulkMoveModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Bulk Move {selectedUniqueConvs.length} Conversations</span>
              <button className="btn sm" onClick={() => setBulkMoveModal(null)}>
                Cancel
              </button>
            </div>
            <label className="stat-label">Target Project</label>
            <select
              className="select"
              value={bulkMoveModal.targetProjectId}
              onChange={(e) =>
                setBulkMoveModal({ ...bulkMoveModal, targetProjectId: e.target.value })
              }
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.workspacePaths[0] || p.id})
                </option>
              ))}
            </select>
            <label className="stat-label">Move Mode</label>
            <select
              className="select"
              value={bulkMoveModal.mode}
              onChange={(e) =>
                setBulkMoveModal({
                  ...bulkMoveModal,
                  mode: e.target.value as MoveConversationMode,
                })
              }
            >
              <option value="safe_rehome" disabled={!lsConnected && !canSendMessage}>
                Fork as New Chat in Target (Copies brain/ docs only — empty chat history{!lsConnected && canSendMessage ? ' via Side Panel' : ''})
              </option>
              <option value="rebind_sqlite">
                Move Existing Conversations (Keep all chat messages &amp; UUIDs; update SQLite &amp; trajectory metadata)
              </option>
            </select>
            {bulkMoveModal.mode === 'safe_rehome' ? (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={bulkMoveModal.copyPlansAndScratch}
                    onChange={(e) =>
                      setBulkMoveModal({ ...bulkMoveModal, copyPlansAndScratch: e.target.checked })
                    }
                  />
                  Copy all Markdown plans, scratch/**, .user_uploaded/** &amp; recordings recursively
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    disabled={bulkMoveModal.deleteOriginal}
                    checked={bulkMoveModal.archiveOriginal && !bulkMoveModal.deleteOriginal}
                    onChange={(e) =>
                      setBulkMoveModal({ ...bulkMoveModal, archiveOriginal: e.target.checked })
                    }
                  />
                  Archive original conversations after moving
                </label>
                {!lsConnected && canSendMessage && onRequestLiveMoveViaChat && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={bulkMoveModal.deleteOriginal}
                      onChange={(e) =>
                        setBulkMoveModal({ ...bulkMoveModal, deleteOriginal: e.target.checked })
                      }
                    />
                    Permanently delete original conversations instead of archiving
                  </label>
                )}
              </>
            ) : (
              <div className="banner warning">
                Preserves all chat messages and UUIDs across summary DBs + protobuf trajectory metadata. If Antigravity is running, close Antigravity or re-run if its session cache reverts on exit.
              </div>
            )}
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              {bulkMoveModal.mode === 'safe_rehome' && !lsConnected && canSendMessage && onRequestLiveMoveViaChat ? (
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={async () => {
                    const targetProj = projects.find((p) => p.id === bulkMoveModal.targetProjectId);
                    if (!targetProj) return;
                    await onRequestLiveMoveViaChat({
                      convs: selectedUniqueConvs,
                      targetProject: targetProj,
                      copyPlansAndScratch: bulkMoveModal.copyPlansAndScratch,
                      archiveOriginal: bulkMoveModal.archiveOriginal,
                      deleteOriginal: bulkMoveModal.deleteOriginal,
                    });
                    setSelectedConvIds(new Set());
                    setBulkMoveModal(null);
                  }}
                >
                  Move {selectedUniqueConvs.length} via Live Chat Agent (Recommended)
                </button>
              ) : (
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={async () => {
                    await onBulkMoveConversations({
                      conversationIds: selectedUniqueConvs.map((c) => c.id),
                      targetProjectId: bulkMoveModal.targetProjectId,
                      mode: bulkMoveModal.mode,
                      archiveOriginal: bulkMoveModal.archiveOriginal,
                      copyPlansAndScratch: bulkMoveModal.copyPlansAndScratch,
                    });
                    setSelectedConvIds(new Set());
                    setBulkMoveModal(null);
                  }}
                >
                  Move {selectedUniqueConvs.length} Conversations
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bulk Backup Modal */}
      {bulkBackupModal && (
        <div className="modal-backdrop" onClick={() => setBulkBackupModal(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Bulk Backup {selectedUniqueConvs.length} Conversations</span>
              <button className="btn sm" onClick={() => setBulkBackupModal(null)}>
                Cancel
              </button>
            </div>
            <label className="stat-label">Archive Format</label>
            <select
              className="select"
              value={bulkBackupModal.format}
              onChange={(e) =>
                setBulkBackupModal({
                  ...bulkBackupModal,
                  format: e.target.value as BackupFormat,
                })
              }
            >
              <option value="zip">.zip (Windows bsdtar)</option>
              <option value="tar.gz">.tar.gz (Gzipped Tarball)</option>
            </select>
            <label className="stat-label">Output Directory (optional override)</label>
            <input
              className="input mono"
              placeholder={backupRoot}
              value={bulkBackupModal.outputDir}
              onChange={(e) =>
                setBulkBackupModal({ ...bulkBackupModal, outputDir: e.target.value })
              }
            />
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  await onBulkBackupConversations({
                    conversationIds: selectedUniqueConvs.map((c) => c.id),
                    format: bulkBackupModal.format,
                    outputDir: bulkBackupModal.outputDir.trim() || undefined,
                  });
                  setSelectedConvIds(new Set());
                  setBulkBackupModal(null);
                }}
              >
                Backup {selectedUniqueConvs.length} Conversations
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Repair Legacy Links Modal */}
      {repairLinksModal && onRepairLegacyLinks && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!repairLinksModal.running) setRepairLinksModal(null);
          }}
        >
          <div className="modal-box" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Repair Legacy Artifact &amp; Chat Links</span>
              <button
                className="btn sm"
                disabled={repairLinksModal.running}
                onClick={() => setRepairLinksModal(null)}
              >
                Close
              </button>
            </div>
            <div className="banner info" style={{ justifyContent: 'flex-start' }}>
              <span>
                Losslessly rewrites legacy paths across all 4 encodings (<code>file:///</code> URIs, Windows <code>\</code>, JSON <code>\\</code>, and <code>/</code>). Rotated SQLite <code>.bak-*</code> snapshots and pre-change file backups are created automatically before applying.
              </span>
            </div>
            <div className="list-stack" style={{ gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="stat-label">Path Rewrite Rules (most specific first automatically)</span>
                <button
                  type="button"
                  className="btn sm"
                  disabled={repairLinksModal.running}
                  onClick={() =>
                    setRepairLinksModal({
                      ...repairLinksModal,
                      rules: [...repairLinksModal.rules, { oldPath: '', newPath: '' }],
                      preview: null,
                    })
                  }
                >
                  <Plus size={11} /> Add Rule
                </button>
              </div>
              {repairLinksModal.rules.map((rule, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 6 }}>
                  <input
                    className="input mono"
                    placeholder="Old path (e.g. C:\Users\...\OldFolder)"
                    value={rule.oldPath}
                    onChange={(e) => {
                      const nextRules = repairLinksModal.rules.map((r, i) =>
                        i === idx ? { ...r, oldPath: e.target.value } : r,
                      );
                      setRepairLinksModal({ ...repairLinksModal, rules: nextRules, preview: null });
                    }}
                  />
                  <input
                    className="input mono"
                    placeholder="New path (e.g. C:\Users\...\Projects\NewFolder)"
                    value={rule.newPath}
                    onChange={(e) => {
                      const nextRules = repairLinksModal.rules.map((r, i) =>
                        i === idx ? { ...r, newPath: e.target.value } : r,
                      );
                      setRepairLinksModal({ ...repairLinksModal, rules: nextRules, preview: null });
                    }}
                  />
                  <button
                    type="button"
                    className="btn sm danger"
                    disabled={repairLinksModal.running || repairLinksModal.rules.length <= 1}
                    title="Remove rule"
                    onClick={() =>
                      setRepairLinksModal({
                        ...repairLinksModal,
                        rules: repairLinksModal.rules.filter((_, i) => i !== idx),
                        preview: null,
                      })
                    }
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={repairLinksModal.includeChatDbs}
                  onChange={(e) =>
                    setRepairLinksModal({ ...repairLinksModal, includeChatDbs: e.target.checked, preview: null })
                  }
                />
                Chat Step DBs (protobuf)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={repairLinksModal.includeBrainMarkdown}
                  onChange={(e) =>
                    setRepairLinksModal({ ...repairLinksModal, includeBrainMarkdown: e.target.checked, preview: null })
                  }
                />
                Brain Artifacts (*.md)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={repairLinksModal.includeTranscripts}
                  onChange={(e) =>
                    setRepairLinksModal({ ...repairLinksModal, includeTranscripts: e.target.checked, preview: null })
                  }
                />
                Transcripts (.jsonl)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={repairLinksModal.includeWorkspaceFiles}
                  onChange={(e) =>
                    setRepairLinksModal({ ...repairLinksModal, includeWorkspaceFiles: e.target.checked, preview: null })
                  }
                />
                Workspace Files
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={repairLinksModal.includeGlobalSkills}
                  onChange={(e) =>
                    setRepairLinksModal({ ...repairLinksModal, includeGlobalSkills: e.target.checked, preview: null })
                  }
                />
                Global Skills
              </label>
            </div>

            <div>
              <label className="stat-label">Exclude Conversation IDs (optional, comma-separated)</label>
              <input
                className="input mono"
                placeholder="uuid-1, uuid-2"
                value={repairLinksModal.excludeConversationIds}
                onChange={(e) =>
                  setRepairLinksModal({
                    ...repairLinksModal,
                    excludeConversationIds: e.target.value,
                    preview: null,
                  })
                }
              />
            </div>

            {repairLinksModal.preview && (
              <div className="banner success" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <strong>
                    {repairLinksModal.preview.dryRun ? 'Dry-Run Preview:' : 'Repair Applied:'}
                  </strong>{' '}
                  {repairLinksModal.preview.totalReplacements} replacement(s) across{' '}
                  {repairLinksModal.preview.chatDbsPatched}/{repairLinksModal.preview.chatDbsScanned} chat DB(s) (
                  {repairLinksModal.preview.stepBlobsUpdated} blobs),{' '}
                  {repairLinksModal.preview.brainFilesUpdated} brain file(s),{' '}
                  {repairLinksModal.preview.transcriptFilesUpdated} transcript file(s),{' '}
                  {repairLinksModal.preview.workspaceFilesUpdated} workspace file(s), and{' '}
                  {repairLinksModal.preview.skillFilesUpdated} skill file(s).
                  {repairLinksModal.preview.backupArchiveDir && (
                    <div className="mono" style={{ marginTop: 4, fontSize: 11, wordBreak: 'break-all' }}>
                      Backup archive: {repairLinksModal.preview.backupArchiveDir}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn"
                disabled={
                  busy ||
                  repairLinksModal.running ||
                  !repairLinksModal.rules.some((r) => r.oldPath.trim() && r.newPath.trim())
                }
                onClick={async () => {
                  const validRules = repairLinksModal.rules
                    .map((r) => ({ oldPath: r.oldPath.trim(), newPath: r.newPath.trim() }))
                    .filter((r) => r.oldPath && r.newPath);
                  const excludeIds = repairLinksModal.excludeConversationIds
                    .split(/[,\s]+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  setRepairLinksModal((prev) => (prev ? { ...prev, running: true } : null));
                  try {
                    const res = await onRepairLegacyLinks({
                      rules: validRules,
                      includeChatDbs: repairLinksModal.includeChatDbs,
                      includeBrainMarkdown: repairLinksModal.includeBrainMarkdown,
                      includeTranscripts: repairLinksModal.includeTranscripts,
                      includeWorkspaceFiles: repairLinksModal.includeWorkspaceFiles,
                      includeGlobalSkills: repairLinksModal.includeGlobalSkills,
                      excludeConversationIds: excludeIds.length ? excludeIds : undefined,
                      dryRun: true,
                    });
                    setRepairLinksModal((prev) =>
                      prev ? { ...prev, preview: res, running: false } : null,
                    );
                  } catch {
                    setRepairLinksModal((prev) => (prev ? { ...prev, running: false } : null));
                  }
                }}
              >
                <Eye size={12} /> Dry-Run Preview
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={
                  busy ||
                  repairLinksModal.running ||
                  !repairLinksModal.rules.some((r) => r.oldPath.trim() && r.newPath.trim())
                }
                onClick={async () => {
                  const validRules = repairLinksModal.rules
                    .map((r) => ({ oldPath: r.oldPath.trim(), newPath: r.newPath.trim() }))
                    .filter((r) => r.oldPath && r.newPath);
                  const excludeIds = repairLinksModal.excludeConversationIds
                    .split(/[,\s]+/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                  setRepairLinksModal((prev) => (prev ? { ...prev, running: true } : null));
                  try {
                    const res = await onRepairLegacyLinks({
                      rules: validRules,
                      includeChatDbs: repairLinksModal.includeChatDbs,
                      includeBrainMarkdown: repairLinksModal.includeBrainMarkdown,
                      includeTranscripts: repairLinksModal.includeTranscripts,
                      includeWorkspaceFiles: repairLinksModal.includeWorkspaceFiles,
                      includeGlobalSkills: repairLinksModal.includeGlobalSkills,
                      excludeConversationIds: excludeIds.length ? excludeIds : undefined,
                      dryRun: false,
                    });
                    setRepairLinksModal((prev) =>
                      prev ? { ...prev, preview: res, running: false } : null,
                    );
                  } catch {
                    setRepairLinksModal((prev) => (prev ? { ...prev, running: false } : null));
                  }
                }}
              >
                <Link2 size={12} /> Apply Repair
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Universal Export for LLM Modal */}
      {llmExportModal && onExportForLlm && (
        <ExportForLlmModal
          initial={llmExportModal}
          projects={projects}
          conversations={conversations}
          backups={backups}
          busy={busy}
          onClose={() => setLlmExportModal(null)}
          onRunExport={onExportForLlm}
          onOpenExportPath={onOpenExportPath}
        />
      )}
    </div>
  );
};
