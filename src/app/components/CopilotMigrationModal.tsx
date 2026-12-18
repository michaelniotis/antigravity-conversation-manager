import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  FileArchive,
  FileText,
  FolderOutput,
  RefreshCw,
  Rocket,
  Send,
  X,
} from 'lucide-react';
import type {
  BackupRecord,
  ConversationEntry,
  CopilotDeliveryMode,
  CopilotMigrationOptions,
  CopilotMigrationResult,
  CopilotOutputPackage,
  CopilotSourceKind,
  CopilotTargetPlatform,
  CopilotToolCallDetail,
  ProjectSummary,
  VsCodeDetectionResult,
  VsCodeOpenFolderResult,
  VsCodeWorkspaceMatch,
} from '../../shared/types';
import { formatBytes } from '../utils';

export interface CopilotModalInitialState {
  sourceKind: CopilotSourceKind;
  targetId?: string;
  conversationIds?: string[];
  sourceFilePath?: string;
  workspacePath?: string;
  label?: string;
}

interface CopilotMigrationModalProps {
  initial: CopilotModalInitialState;
  projects: ProjectSummary[];
  conversations: ConversationEntry[];
  backups: BackupRecord[];
  busy: boolean;
  onClose: () => void;
  onRunMigration: (options: CopilotMigrationOptions) => Promise<CopilotMigrationResult>;
  onDetectVsCodeWorkspaces: (
    workspacePath?: string,
    customUserDataDir?: string,
  ) => Promise<VsCodeDetectionResult>;
  onOpenFolderInVsCode?: (
    folderPath: string,
    customUserDataDir?: string,
  ) => Promise<VsCodeOpenFolderResult>;
  onOpenFile?: (filePath: string) => Promise<void>;
}

function normCmp(p: string): string {
  return p.trim().replace(/[\\/]+$/, '').toLowerCase();
}

export const CopilotMigrationModal: React.FC<CopilotMigrationModalProps> = ({
  initial,
  projects,
  conversations,
  backups,
  busy,
  onClose,
  onRunMigration,
  onDetectVsCodeWorkspaces,
  onOpenFolderInVsCode,
  onOpenFile,
}) => {
  const realProjects = useMemo(
    () => projects.filter((p) => !p.isVirtual && p.workspacePaths.length > 0),
    [projects],
  );
  const existingBackups = useMemo(() => backups.filter((b) => b.fileStillExists), [backups]);

  const [sourceKind, setSourceKind] = useState<CopilotSourceKind>(initial.sourceKind);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    initial.sourceKind === 'project' && initial.targetId
      ? initial.targetId
      : realProjects[0]?.id || projects[0]?.id || '',
  );
  const [selectedConversationId, setSelectedConversationId] = useState<string>(
    initial.sourceKind === 'conversation' && initial.targetId
      ? initial.targetId
      : conversations[0]?.id || '',
  );
  const [bulkIds] = useState<string[]>(initial.conversationIds ?? []);
  const [sourceFilePath, setSourceFilePath] = useState<string>(
    initial.sourceFilePath ||
      (initial.sourceKind === 'backup_archive' ? existingBackups[0]?.archivePath || '' : ''),
  );

  const [targetPlatform, setTargetPlatform] = useState<CopilotTargetPlatform>('vscode_copilot');
  const [deliveryMode, setDeliveryMode] = useState<CopilotDeliveryMode>('portable_export');
  const [outputPackage, setOutputPackage] = useState<CopilotOutputPackage>('folder');
  const [outputDir, setOutputDir] = useState<string>('');

  // Unified VS Code destination state
  const [targetWorkspacePath, setTargetWorkspacePath] = useState<string>(
    initial.workspacePath || '',
  );
  const [useGlobalEmptyWindow, setUseGlobalEmptyWindow] = useState<boolean>(false);
  const [vsCodeStorageDir, setVsCodeStorageDir] = useState<string>('');
  const [vsCodeUserDataDir, setVsCodeUserDataDir] = useState<string>('');
  const [vsCodeSessionFormat, setVsCodeSessionFormat] = useState<'auto' | 'jsonl' | 'json'>('auto');
  const [showAdvancedVsCode, setShowAdvancedVsCode] = useState<boolean>(false);

  const [detection, setDetection] = useState<VsCodeDetectionResult | null>(null);
  const [detectingVsCode, setDetectingVsCode] = useState<boolean>(false);
  const [openingVsCode, setOpeningVsCode] = useState<boolean>(false);
  const [vsCodeStatusNote, setVsCodeStatusNote] = useState<string | null>(null);

  const [toolCallDetail, setToolCallDetail] = useState<CopilotToolCallDetail>('concise');
  const [includeBrainArtifacts, setIncludeBrainArtifacts] = useState<boolean>(true);
  const [includeMedia, setIncludeMedia] = useState<boolean>(false);
  const [convertCustomizations, setConvertCustomizations] = useState<boolean>(true);
  const [includeArchived, setIncludeArchived] = useState<boolean>(false);
  const [includeSubagents, setIncludeSubagents] = useState<boolean>(false);
  const [includeWorkspaceCopy, setIncludeWorkspaceCopy] = useState<boolean>(false);

  const [running, setRunning] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<CopilotMigrationResult | null>(null);

  const inferredWorkspacePath = useMemo(() => {
    if (sourceKind === 'project') {
      const p = projects.find((x) => x.id === selectedProjectId);
      return p?.workspacePaths[0] || '';
    }
    if (sourceKind === 'conversation') {
      const c = conversations.find((x) => x.id === selectedConversationId);
      return c?.workspacePath || '';
    }
    if (sourceKind === 'conversations_bulk' && bulkIds.length > 0) {
      const first = conversations.find((x) => bulkIds.includes(x.id) && x.workspacePath);
      return first?.workspacePath || '';
    }
    return initial.workspacePath || '';
  }, [
    sourceKind,
    selectedProjectId,
    selectedConversationId,
    bulkIds,
    projects,
    conversations,
    initial.workspacePath,
  ]);

  const effectiveWorkspacePath = useGlobalEmptyWindow
    ? ''
    : targetWorkspacePath.trim() || inferredWorkspacePath;

  const runDetection = useCallback(
    async (wsPath?: string, customRoot?: string) => {
      setDetectingVsCode(true);
      try {
        const res = await onDetectVsCodeWorkspaces(
          wsPath?.trim() || undefined,
          customRoot?.trim() || undefined,
        );
        setDetection(res);
        return res;
      } catch {
        setDetection(null);
        return null;
      } finally {
        setDetectingVsCode(false);
      }
    },
    [onDetectVsCodeWorkspaces],
  );

  // Auto-scan VS Code whenever in Direct Workspace or Direct + workspaceStorage mode
  useEffect(() => {
    if (
      targetPlatform !== 'vscode_copilot' ||
      (deliveryMode !== 'direct_workspace' && deliveryMode !== 'direct_vscode_storage')
    ) {
      return;
    }
    void runDetection(effectiveWorkspacePath, vsCodeUserDataDir);
  }, [targetPlatform, deliveryMode, effectiveWorkspacePath, vsCodeUserDataDir, runDetection]);

  const vsCodeMatches = detection?.matches ?? [];
  const exactMatches = useMemo(
    () =>
      vsCodeMatches.filter(
        (m) => m.matchKind === 'exact_match' || m.matchKind === 'multi_root_match',
      ),
    [vsCodeMatches],
  );
  const otherVsCodeWorkspaces = useMemo(
    () => vsCodeMatches.filter((m) => m.matchKind === 'other_workspace'),
    [vsCodeMatches],
  );
  const globalWindowMatches = useMemo(
    () => vsCodeMatches.filter((m) => m.isGlobalWindow),
    [vsCodeMatches],
  );

  // Resolve the currently linked VS Code storage match (explicit override, global window, or auto-matched)
  const linkedVsCodeMatch: VsCodeWorkspaceMatch | null = useMemo(() => {
    if (vsCodeStorageDir.trim()) {
      const byDir = vsCodeMatches.find(
        (m) => normCmp(m.storageDir) === normCmp(vsCodeStorageDir),
      );
      if (byDir) return byDir;
    }
    if (useGlobalEmptyWindow) {
      return globalWindowMatches[0] ?? null;
    }
    if (exactMatches.length > 0) {
      return exactMatches[0];
    }
    if (effectiveWorkspacePath) {
      const byPath = vsCodeMatches.find(
        (m) =>
          !m.isGlobalWindow &&
          (normCmp(m.workspacePath) === normCmp(effectiveWorkspacePath) ||
            m.workspaceFolderPaths.some((fp) => normCmp(fp) === normCmp(effectiveWorkspacePath))),
      );
      if (byPath) return byPath;
    }
    return null;
  }, [
    vsCodeStorageDir,
    vsCodeMatches,
    useGlobalEmptyWindow,
    globalWindowMatches,
    exactMatches,
    effectiveWorkspacePath,
  ]);

  const selectVsCodeMatch = (match: VsCodeWorkspaceMatch) => {
    setResult(null);
    setVsCodeStatusNote(null);
    if (match.isGlobalWindow) {
      setUseGlobalEmptyWindow(true);
      setVsCodeStorageDir(match.storageDir);
      setTargetWorkspacePath('');
    } else {
      setUseGlobalEmptyWindow(false);
      setVsCodeStorageDir(match.storageDir);
      const preferredFolder =
        match.isMultiRoot && match.workspaceFolderPaths.length > 0
          ? match.workspaceFolderPaths[0]
          : match.workspacePath;
      setTargetWorkspacePath(preferredFolder);
    }
  };

  const selectAntigravityFolder = (folderPath: string) => {
    setResult(null);
    setVsCodeStatusNote(null);
    setUseGlobalEmptyWindow(false);
    setTargetWorkspacePath(folderPath);
    const matched = vsCodeMatches.find(
      (m) =>
        !m.isGlobalWindow &&
        (normCmp(m.workspacePath) === normCmp(folderPath) ||
          m.workspaceFolderPaths.some((fp) => normCmp(fp) === normCmp(folderPath))),
    );
    setVsCodeStorageDir(matched ? matched.storageDir : '');
  };

  // Value for the unified destination <select>
  const destinationSelectValue = useMemo(() => {
    if (useGlobalEmptyWindow) {
      return linkedVsCodeMatch ? `vscode:${linkedVsCodeMatch.id}` : 'global:auto';
    }
    if (linkedVsCodeMatch && !linkedVsCodeMatch.isGlobalWindow) {
      return `vscode:${linkedVsCodeMatch.id}`;
    }
    if (effectiveWorkspacePath) {
      const agyProj = realProjects.find(
        (p) => normCmp(p.workspacePaths[0]) === normCmp(effectiveWorkspacePath),
      );
      if (agyProj) return `agy:${agyProj.id}`;
    }
    return 'custom';
  }, [useGlobalEmptyWindow, linkedVsCodeMatch, effectiveWorkspacePath, realProjects]);

  const handleOpenInVsCode = async () => {
    if (!onOpenFolderInVsCode || !effectiveWorkspacePath) return;
    setOpeningVsCode(true);
    setErrorMsg(null);
    setVsCodeStatusNote(null);
    try {
      const openRes = await onOpenFolderInVsCode(
        effectiveWorkspacePath,
        vsCodeUserDataDir.trim() || undefined,
      );
      setDetection(openRes.detection);
      setVsCodeStatusNote(openRes.message);
      const newlyMatched = openRes.detection.matches.find(
        (m) => m.matchKind === 'exact_match' || m.matchKind === 'multi_root_match',
      );
      if (newlyMatched) {
        setVsCodeStorageDir(newlyMatched.storageDir);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setOpeningVsCode(false);
    }
  };

  const subtitle = useMemo(() => {
    if (sourceKind === 'project') {
      const p = projects.find((x) => x.id === selectedProjectId);
      return p
        ? `Source: Project · ${p.name} (${p.nonGarbageConversationCount ?? p.conversationCount} conversations)`
        : 'Source: Project';
    }
    if (sourceKind === 'conversation') {
      const c = conversations.find((x) => x.id === selectedConversationId);
      return c ? `Source: Conversation · ${c.title}` : 'Source: Conversation';
    }
    if (sourceKind === 'conversations_bulk') {
      return `Source: Bulk Selection · ${bulkIds.length} conversation(s)`;
    }
    if (sourceKind === 'backup_archive') {
      return 'Source: Backup Archive (.zip / .tar.gz)';
    }
    return 'Source: Exported Markdown (.md)';
  }, [sourceKind, selectedProjectId, selectedConversationId, bulkIds.length, projects, conversations]);

  const buildOptions = (dryRun: boolean): CopilotMigrationOptions => {
    const effectiveDelivery: CopilotDeliveryMode =
      targetPlatform === 'm365_copilot' ? 'portable_export' : deliveryMode;

    const resolvedStorageDir =
      effectiveDelivery === 'direct_vscode_storage'
        ? vsCodeStorageDir.trim() || linkedVsCodeMatch?.storageDir || undefined
        : undefined;

    return {
      sourceKind,
      targetPlatform,
      deliveryMode: effectiveDelivery,
      outputPackage: effectiveDelivery === 'portable_export' ? outputPackage : 'folder',
      targetId:
        sourceKind === 'project'
          ? selectedProjectId
          : sourceKind === 'conversation'
            ? selectedConversationId
            : undefined,
      conversationIds: sourceKind === 'conversations_bulk' ? bulkIds : undefined,
      sourceFilePath:
        sourceKind === 'backup_archive' || sourceKind === 'markdown_export'
          ? sourceFilePath.trim()
          : undefined,
      outputDir: outputDir.trim() || undefined,
      targetWorkspacePath: useGlobalEmptyWindow ? undefined : effectiveWorkspacePath || undefined,
      vsCodeStorageDir: resolvedStorageDir,
      vsCodeUserDataDir: vsCodeUserDataDir.trim() || undefined,
      useGlobalEmptyWindow:
        effectiveDelivery === 'direct_vscode_storage' && useGlobalEmptyWindow,
      vsCodeSessionFormat:
        effectiveDelivery === 'direct_vscode_storage' ? vsCodeSessionFormat : undefined,
      toolCallDetail,
      includeBrainArtifacts,
      includeMedia,
      convertCustomizations,
      includeArchived,
      includeSubagents,
      includeWorkspaceCopy:
        targetPlatform === 'vscode_copilot' && effectiveDelivery === 'portable_export'
          ? includeWorkspaceCopy
          : false,
      dryRun,
    };
  };

  const canRun = useMemo(() => {
    if (running || busy || openingVsCode) return false;
    if (sourceKind === 'project') return Boolean(selectedProjectId);
    if (sourceKind === 'conversation') return Boolean(selectedConversationId);
    if (sourceKind === 'conversations_bulk') return bulkIds.length > 0;
    return Boolean(sourceFilePath.trim());
  }, [
    running,
    busy,
    openingVsCode,
    sourceKind,
    selectedProjectId,
    selectedConversationId,
    bulkIds.length,
    sourceFilePath,
  ]);

  const execute = async (dryRun: boolean) => {
    setErrorMsg(null);
    setRunning(true);
    try {
      const res = await onRunMigration(buildOptions(dryRun));
      setResult(res);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const actionBadgeClass = (action: CopilotMigrationResult['plannedFiles'][number]['action']) => {
    if (action === 'create') return 'badge success';
    if (action === 'inject_sqlite') return 'badge info';
    return 'badge warning';
  };

  const actionLabel = (action: CopilotMigrationResult['plannedFiles'][number]['action']) => {
    if (action === 'create') return 'CREATE';
    if (action === 'merge') return 'MERGE + .BAK';
    if (action === 'inject_sqlite') return 'SQLITE INJECT';
    return 'BACKUP + WRITE';
  };

  return (
    <div className="modal-backdrop" onClick={() => !running && onClose()}>
      <div
        className="modal-box"
        style={{ maxWidth: 840, maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="card-header">
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
              <Send size={14} /> Export / Migrate to Copilot
            </div>
            <div className="stat-label truncate">{subtitle}</div>
          </div>
          <button className="btn sm" disabled={running} onClick={onClose} aria-label="Close">
            <X size={13} />
          </button>
        </div>

        {/* Source Mode Selector */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="stat-label">Source Mode</span>
          <div className="toolbar" style={{ flexWrap: 'wrap' }}>
            {bulkIds.length > 0 && (
              <button
                type="button"
                className={`btn sm ${sourceKind === 'conversations_bulk' ? 'primary' : ''}`}
                onClick={() => {
                  setSourceKind('conversations_bulk');
                  setResult(null);
                }}
              >
                Bulk Selection ({bulkIds.length})
              </button>
            )}
            <button
              type="button"
              className={`btn sm ${sourceKind === 'project' ? 'primary' : ''}`}
              onClick={() => {
                setSourceKind('project');
                setResult(null);
              }}
            >
              Live Project
            </button>
            <button
              type="button"
              className={`btn sm ${sourceKind === 'conversation' ? 'primary' : ''}`}
              onClick={() => {
                setSourceKind('conversation');
                setResult(null);
              }}
            >
              Conversation
            </button>
            <button
              type="button"
              className={`btn sm ${sourceKind === 'backup_archive' ? 'primary' : ''}`}
              onClick={() => {
                setSourceKind('backup_archive');
                if (!sourceFilePath && existingBackups[0]) {
                  setSourceFilePath(existingBackups[0].archivePath);
                }
                setResult(null);
              }}
            >
              <FileArchive size={11} /> From Backup (.zip/.tar.gz)
            </button>
            <button
              type="button"
              className={`btn sm ${sourceKind === 'markdown_export' ? 'primary' : ''}`}
              onClick={() => {
                setSourceKind('markdown_export');
                setResult(null);
              }}
            >
              <FileText size={11} /> From Export (.md)
            </button>
          </div>

          {sourceKind === 'project' && (
            <select
              className="select"
              value={selectedProjectId}
              onChange={(e) => {
                setSelectedProjectId(e.target.value);
                setTargetWorkspacePath('');
                setVsCodeStorageDir('');
                setUseGlobalEmptyWindow(false);
                setResult(null);
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.nonGarbageConversationCount ?? p.conversationCount} chats)
                  {p.workspacePaths[0] ? ` — ${p.workspacePaths[0]}` : ' — Virtual'}
                </option>
              ))}
            </select>
          )}

          {sourceKind === 'conversation' && (
            <select
              className="select"
              value={selectedConversationId}
              onChange={(e) => {
                setSelectedConversationId(e.target.value);
                setTargetWorkspacePath('');
                setVsCodeStorageDir('');
                setUseGlobalEmptyWindow(false);
                setResult(null);
              }}
            >
              {conversations.map((c) => (
                <option key={`${c.source}:${c.id}`} value={c.id}>
                  [{c.projectName}] {c.title} ({c.id.slice(0, 8)})
                </option>
              ))}
            </select>
          )}

          {sourceKind === 'backup_archive' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {existingBackups.length > 0 && (
                <select
                  className="select"
                  value={existingBackups.some((b) => b.archivePath === sourceFilePath) ? sourceFilePath : ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      setSourceFilePath(e.target.value);
                      setResult(null);
                    }
                  }}
                >
                  <option value="">-- Pick a saved Conversation Manager backup --</option>
                  {existingBackups.map((b) => (
                    <option key={b.id} value={b.archivePath}>
                      [{b.kind}] {b.targetName} ({formatBytes(b.bytes)}) — {b.archivePath}
                    </option>
                  ))}
                </select>
              )}
              <input
                className="input mono"
                placeholder="Path to .zip or .tar.gz backup archive..."
                value={sourceFilePath}
                onChange={(e) => {
                  setSourceFilePath(e.target.value);
                  setResult(null);
                }}
              />
            </div>
          )}

          {sourceKind === 'markdown_export' && (
            <input
              className="input mono"
              placeholder="Path to exported .md transcript file..."
              value={sourceFilePath}
              onChange={(e) => {
                setSourceFilePath(e.target.value);
                setResult(null);
              }}
            />
          )}
        </div>

        {/* Target Platform Selector */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span className="stat-label">Target Copilot Platform</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              className={`card ${targetPlatform === 'vscode_copilot' ? 'selected' : ''}`}
              style={{
                textAlign: 'left',
                cursor: 'pointer',
                color: 'inherit',
                borderColor: targetPlatform === 'vscode_copilot' ? 'var(--ring)' : undefined,
                padding: 10,
              }}
              onClick={() => {
                setTargetPlatform('vscode_copilot');
                setResult(null);
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <strong>VS Code GitHub Copilot</strong>
                {targetPlatform === 'vscode_copilot' && <span className="badge success">ACTIVE</span>}
              </div>
              <div className="stat-label" style={{ marginTop: 4 }}>
                Chat v3 <code>.json/.jsonl</code> + <code>.github/</code> instructions, skills &amp; prompts + <code>workspaceStorage</code> injection
              </div>
            </button>

            <button
              type="button"
              className={`card ${targetPlatform === 'm365_copilot' ? 'selected' : ''}`}
              style={{
                textAlign: 'left',
                cursor: 'pointer',
                color: 'inherit',
                borderColor: targetPlatform === 'm365_copilot' ? 'var(--ring)' : undefined,
                padding: 10,
              }}
              onClick={() => {
                setTargetPlatform('m365_copilot');
                setResult(null);
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <strong>Microsoft 365 Copilot / Copilot Studio</strong>
                {targetPlatform === 'm365_copilot' && <span className="badge success">ACTIVE</span>}
              </div>
              <div className="stat-label" style={{ marginTop: 4 }}>
                Knowledge pack + <code>&lt;=8,000</code>-char System Instructions + chunked Markdown for Notebooks &amp; OneDrive/SharePoint
              </div>
            </button>
          </div>
        </div>

        {/* Delivery Mode */}
        {targetPlatform === 'vscode_copilot' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span className="stat-label">Delivery Mode</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="copilotDelivery"
                  checked={deliveryMode === 'portable_export'}
                  onChange={() => {
                    setDeliveryMode('portable_export');
                    setUseGlobalEmptyWindow(false);
                    setResult(null);
                  }}
                />
                Portable Export (Folder / .zip)
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="copilotDelivery"
                  checked={deliveryMode === 'direct_workspace'}
                  onChange={() => {
                    setDeliveryMode('direct_workspace');
                    setUseGlobalEmptyWindow(false);
                    setResult(null);
                  }}
                />
                <span>
                  Direct Workspace (<code>.github/</code> merge + <code>.bak</code>)
                </span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="copilotDelivery"
                  checked={deliveryMode === 'direct_vscode_storage'}
                  onChange={() => {
                    setDeliveryMode('direct_vscode_storage');
                    setResult(null);
                  }}
                />
                <span>
                  Direct + VS Code <code>workspaceStorage</code> Injection
                </span>
              </label>
            </div>

            {/* Unified Destination VS Code Workspace & Storage Card */}
            {(deliveryMode === 'direct_workspace' || deliveryMode === 'direct_vscode_storage') && (
              <div
                className="card"
                style={{
                  padding: 10,
                  gap: 8,
                  borderColor: 'var(--ring)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 12 }}>Destination VS Code Workspace &amp; Storage</strong>
                    <span className="badge info">
                      {detectingVsCode
                        ? 'Scanning VS Code...'
                        : `${vsCodeMatches.length} VS Code target(s) detected`}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={detectingVsCode || openingVsCode}
                    onClick={() => void runDetection(effectiveWorkspacePath, vsCodeUserDataDir)}
                  >
                    <RefreshCw size={11} /> Rescan
                  </button>
                </div>

                {/* Grouped Destination Picker */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label className="stat-label">
                    Pick Destination (auto-links Target Project Folder + VS Code Storage):
                  </label>
                  <select
                    className="select mono"
                    value={destinationSelectValue}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === 'custom') {
                        setUseGlobalEmptyWindow(false);
                        setVsCodeStorageDir('');
                        setResult(null);
                      } else if (val === 'global:auto') {
                        setUseGlobalEmptyWindow(true);
                        setVsCodeStorageDir(globalWindowMatches[0]?.storageDir || '');
                        setTargetWorkspacePath('');
                        setResult(null);
                      } else if (val.startsWith('vscode:')) {
                        const id = val.slice('vscode:'.length);
                        const match = vsCodeMatches.find((m) => m.id === id);
                        if (match) selectVsCodeMatch(match);
                      } else if (val.startsWith('agy:')) {
                        const pid = val.slice('agy:'.length);
                        const proj = realProjects.find((p) => p.id === pid);
                        if (proj?.workspacePaths[0]) {
                          selectAntigravityFolder(proj.workspacePaths[0]);
                        }
                      }
                    }}
                  >
                    {exactMatches.length > 0 && (
                      <optgroup label="Matched VS Code Workspace">
                        {exactMatches.map((m) => (
                          <option key={m.id} value={`vscode:${m.id}`}>
                            [{m.edition.toUpperCase()}] {m.workspacePath} ({m.existingSessionCount} chats) — Exact Match
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {otherVsCodeWorkspaces.length > 0 && (
                      <optgroup label="Detected VS Code Workspaces">
                        {otherVsCodeWorkspaces.map((m) => (
                          <option key={m.id} value={`vscode:${m.id}`}>
                            [{m.edition.toUpperCase()}] {m.workspacePath}
                            {m.isMultiRoot ? ' (.code-workspace)' : ''} ({m.existingSessionCount} chats)
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {deliveryMode === 'direct_vscode_storage' && globalWindowMatches.length > 0 && (
                      <optgroup label="VS Code Global / Empty Window">
                        {globalWindowMatches.map((m) => (
                          <option key={m.id} value={`vscode:${m.id}`}>
                            [{m.edition.toUpperCase()}] VS Code Global / Empty Window ({m.existingSessionCount} chats)
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {realProjects.length > 0 && (
                      <optgroup label="Antigravity Project Folders">
                        {realProjects.map((p) => {
                          const ws = p.workspacePaths[0];
                          const hasVs = vsCodeMatches.some(
                            (m) =>
                              !m.isGlobalWindow &&
                              (normCmp(m.workspacePath) === normCmp(ws) ||
                                m.workspaceFolderPaths.some((fp) => normCmp(fp) === normCmp(ws))),
                          );
                          return (
                            <option key={p.id} value={`agy:${p.id}`}>
                              [Antigravity] {ws} — {hasVs ? 'Matched in VS Code' : 'Not opened in VS Code yet'}
                            </option>
                          );
                        })}
                      </optgroup>
                    )}

                    <option value="custom">Custom Destination Folder...</option>
                  </select>
                </div>

                {/* Quick-pick chips for detected VS Code targets */}
                {(vsCodeMatches.length > 0 || deliveryMode === 'direct_vscode_storage') && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 11 }}>
                    <span className="stat-label">Detected in VS Code:</span>
                    {vsCodeMatches
                      .filter((m) => !m.isGlobalWindow)
                      .slice(0, 6)
                      .map((m) => {
                        const isSelected =
                          !useGlobalEmptyWindow &&
                          linkedVsCodeMatch &&
                          normCmp(linkedVsCodeMatch.storageDir) === normCmp(m.storageDir);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            className={`btn sm ${isSelected ? 'primary' : ''}`}
                            title={`${m.workspacePath}\nStorage: ${m.storageDir}`}
                            onClick={() => selectVsCodeMatch(m)}
                          >
                            VS Code {m.edition === 'insiders' ? 'Insiders' : m.edition === 'custom' ? 'Custom' : 'Stable'}:{' '}
                            {m.workspacePath} ({m.existingSessionCount} chats)
                          </button>
                        );
                      })}
                    {deliveryMode === 'direct_vscode_storage' &&
                      globalWindowMatches.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`btn sm ${useGlobalEmptyWindow && linkedVsCodeMatch?.id === m.id ? 'primary' : ''}`}
                          title={`Inject directly into ${m.chatSessionsDir}`}
                          onClick={() => selectVsCodeMatch(m)}
                        >
                          VS Code Global / Empty Window ({m.existingSessionCount} chats)
                        </button>
                      ))}
                    <button
                      type="button"
                      className={`btn sm ${destinationSelectValue === 'custom' ? 'primary' : ''}`}
                      onClick={() => {
                        setUseGlobalEmptyWindow(false);
                        setVsCodeStorageDir('');
                        setResult(null);
                      }}
                    >
                      Custom Folder...
                    </button>
                  </div>
                )}

                {/* Paired Readout Box */}
                <div
                  className="list-stack"
                  style={{
                    background: 'var(--bg-1)',
                    border: '1px solid var(--border-2)',
                    borderRadius: 6,
                    padding: 8,
                    gap: 8,
                  }}
                >
                  {/* Row 1: Target Project Folder */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="stat-label" style={{ minWidth: 235 }}>
                      1. Target Project Folder (<code>.github/</code> &amp; <code>.copilot-handoff/</code>):
                    </span>
                    {useGlobalEmptyWindow ? (
                      <span className="badge info">
                        Global Window Only (no workspace .github/ modified — portable handoff exported)
                      </span>
                    ) : (
                      <input
                        className="input mono"
                        style={{ flex: 1, minWidth: 240 }}
                        placeholder={inferredWorkspacePath || 'Enter destination project folder path...'}
                        value={targetWorkspacePath}
                        onChange={(e) => {
                          setTargetWorkspacePath(e.target.value);
                          setVsCodeStorageDir('');
                          setUseGlobalEmptyWindow(false);
                          setResult(null);
                        }}
                      />
                    )}
                  </div>

                  {/* Row 2: Linked VS Code Storage */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, flexWrap: 'wrap' }}>
                      <span className="stat-label" style={{ minWidth: 235 }}>
                        2. Linked VS Code Storage:
                      </span>
                      {linkedVsCodeMatch ? (
                        <>
                          <span className={`badge ${linkedVsCodeMatch.isGlobalWindow ? 'info' : 'success'}`}>
                            {linkedVsCodeMatch.isGlobalWindow
                              ? 'Global Empty Window'
                              : 'Matched in VS Code'}
                          </span>
                          <span className="stat-label mono truncate" title={linkedVsCodeMatch.storageDir}>
                            {linkedVsCodeMatch.storageDir} ({linkedVsCodeMatch.sessionFileFormat})
                          </span>
                        </>
                      ) : vsCodeStorageDir.trim() ? (
                        <>
                          <span className="badge info">Custom Storage Override</span>
                          <span className="stat-label mono truncate" title={vsCodeStorageDir}>
                            {vsCodeStorageDir}
                          </span>
                        </>
                      ) : (
                        <span className="badge warning">Not opened in VS Code yet</span>
                      )}
                    </div>

                    {!linkedVsCodeMatch && !useGlobalEmptyWindow && effectiveWorkspacePath && onOpenFolderInVsCode && (
                      <button
                        type="button"
                        className="btn sm primary"
                        disabled={openingVsCode || running}
                        title="Launches VS Code on this folder so VS Code generates its workspaceStorage hash, then rescans"
                        onClick={() => void handleOpenInVsCode()}
                      >
                        <ExternalLink size={11} /> {openingVsCode ? 'Opening VS Code...' : 'Open in VS Code & Rescan'}
                      </button>
                    )}
                  </div>
                </div>

                {vsCodeStatusNote && (
                  <div className="banner info" style={{ fontSize: 12 }}>
                    <span>{vsCodeStatusNote}</span>
                  </div>
                )}

                {deliveryMode === 'direct_vscode_storage' && detection?.vsCodeRunning && (
                  <div className="banner warning" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
                    <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                    <span>
                      <strong>VS Code appears to be running.</strong> Close Visual Studio Code before clicking{' '}
                      <strong>Export / Migrate Now</strong> so <code>state.vscdb</code> is not overwritten on exit (portable{' '}
                      <code>.copilot-chat.json</code> files are always generated too).
                    </span>
                  </div>
                )}

                {!useGlobalEmptyWindow && (
                  <div className="banner info" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
                    <span>
                      Existing <code>.github/copilot-instructions.md</code> is preserved using idempotent markers with an automatic{' '}
                      <code>.bak-*</code> backup.
                    </span>
                  </div>
                )}

                {/* Collapsible Advanced VS Code Settings */}
                <div>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ background: 'transparent', border: 'none', padding: '2px 0' }}
                    onClick={() => setShowAdvancedVsCode((v) => !v)}
                  >
                    {showAdvancedVsCode ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span className="stat-label">
                      Advanced VS Code Paths &amp; Session Format (
                      {vsCodeSessionFormat === 'auto'
                        ? `Auto: .${linkedVsCodeMatch?.sessionFileFormat || 'jsonl'} modern`
                        : `.${vsCodeSessionFormat}`}
                      )
                    </span>
                  </button>
                  {showAdvancedVsCode && (
                    <div className="list-stack" style={{ marginTop: 6, gap: 6 }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          className="input mono"
                          style={{ flex: 1 }}
                          placeholder="Custom VS Code User Data / Portable folder (optional)"
                          value={vsCodeUserDataDir}
                          onChange={(e) => {
                            setVsCodeUserDataDir(e.target.value);
                            setResult(null);
                          }}
                        />
                        <button
                          type="button"
                          className="btn sm"
                          disabled={detectingVsCode}
                          onClick={() => void runDetection(effectiveWorkspacePath, vsCodeUserDataDir)}
                        >
                          Scan Root
                        </button>
                      </div>
                      <input
                        className="input mono"
                        placeholder="Manual workspaceStorage/<hash> override (optional)"
                        value={vsCodeStorageDir}
                        onChange={(e) => {
                          setVsCodeStorageDir(e.target.value);
                          setResult(null);
                        }}
                      />
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                        <span className="stat-label">Direct Injection Session Format:</span>
                        <select
                          className="select"
                          value={vsCodeSessionFormat}
                          onChange={(e) => {
                            setVsCodeSessionFormat(e.target.value as 'auto' | 'jsonl' | 'json');
                            setResult(null);
                          }}
                        >
                          <option value="auto">Auto (Modern .jsonl, matches existing)</option>
                          <option value="jsonl">Modern VS Code (.jsonl — kind: 0)</option>
                          <option value="json">Legacy VS Code (.json)</option>
                        </select>
                      </label>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="banner info" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
            <span>
              Generates <code>00_COPILOT_STUDIO_INSTRUCTIONS.md</code> (&le;8,000 chars),{' '}
              <code>01_HANDOFF_BRIEF.md</code>, and semantic Markdown under <code>knowledge/</code>. Tip: set Output Path to a local synced{' '}
              <strong>OneDrive / SharePoint</strong> folder for instant M365 Copilot access.
            </span>
          </div>
        )}

        {/* Content Options */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span className="stat-label">Content &amp; Fidelity Options</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, fontSize: 12 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              Tool Calls:
              <select
                className="select"
                value={toolCallDetail}
                onChange={(e) => {
                  setToolCallDetail(e.target.value as CopilotToolCallDetail);
                  setResult(null);
                }}
              >
                <option value="concise">Concise Summary (Recommended)</option>
                <option value="full">Full Tool JSON Details</option>
                <option value="omit">Omit Tool Calls</option>
              </select>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                checked={includeBrainArtifacts}
                onChange={(e) => {
                  setIncludeBrainArtifacts(e.target.checked);
                  setResult(null);
                }}
              />
              Brain Artifacts (.md)
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                checked={convertCustomizations}
                onChange={(e) => {
                  setConvertCustomizations(e.target.checked);
                  setResult(null);
                }}
              />
              Convert Rules / Skills / Workflows
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                checked={includeMedia}
                onChange={(e) => {
                  setIncludeMedia(e.target.checked);
                  setResult(null);
                }}
              />
              Include Media
            </label>
            {sourceKind === 'project' && (
              <>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={includeArchived}
                    onChange={(e) => {
                      setIncludeArchived(e.target.checked);
                      setResult(null);
                    }}
                  />
                  Include Archived
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <input
                    type="checkbox"
                    checked={includeSubagents}
                    onChange={(e) => {
                      setIncludeSubagents(e.target.checked);
                      setResult(null);
                    }}
                  />
                  Include Subagents
                </label>
              </>
            )}
            {targetPlatform === 'vscode_copilot' && deliveryMode === 'portable_export' && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <input
                  type="checkbox"
                  checked={includeWorkspaceCopy}
                  onChange={(e) => {
                    setIncludeWorkspaceCopy(e.target.checked);
                    setResult(null);
                  }}
                />
                Include Workspace Source Copy
              </label>
            )}
          </div>
        </div>

        {/* Output Path & Package */}
        {(targetPlatform === 'm365_copilot' || deliveryMode === 'portable_export') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="stat-label">
              Output Path (optional — leave blank for default <code>.artifacts/exports/copilot/</code> or <code>backupRoot</code>)
            </label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                className="input mono"
                style={{ flex: 1 }}
                placeholder={
                  targetPlatform === 'm365_copilot'
                    ? 'Auto (or paste local synced OneDrive / SharePoint folder)'
                    : 'Auto (.artifacts/exports/copilot/...)'
                }
                value={outputDir}
                onChange={(e) => {
                  setOutputDir(e.target.value);
                  setResult(null);
                }}
              />
              <button
                type="button"
                className={`btn sm ${outputPackage === 'folder' ? 'primary' : ''}`}
                onClick={() => {
                  setOutputPackage('folder');
                  setResult(null);
                }}
              >
                <FolderOutput size={11} /> Folder
              </button>
              <button
                type="button"
                className={`btn sm ${outputPackage === 'zip' ? 'primary' : ''}`}
                onClick={() => {
                  setOutputPackage('zip');
                  setResult(null);
                }}
              >
                <FileArchive size={11} /> .zip
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="banner danger" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Dry-Run Preview / Completed Result Panel */}
        {result && (
          <div className="card" style={{ padding: 10, gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span style={{ fontWeight: 700, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {result.dryRun ? <Eye size={13} /> : <CheckCircle2 size={13} />}
                {result.dryRun ? 'DRY-RUN PREVIEW' : 'MIGRATION COMPLETE'}:{' '}
                {result.conversationsConverted} chat(s) &middot; {result.turnsConverted} turn(s) &middot;{' '}
                {result.artifactsCopied} artifact(s) &middot; {result.customizationsConverted.rules} rule(s) &middot;{' '}
                {result.customizationsConverted.skills} skill(s) &middot; {result.customizationsConverted.workflows} prompt(s)
              </span>
              {!result.dryRun && result.handoffFilePath && result.outputPackage === 'folder' && onOpenFile && (
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => void onOpenFile(result.handoffFilePath!)}
                >
                  <FileText size={11} /> Open Handoff Brief
                </button>
              )}
            </div>

            <div className="stat-label mono truncate" title={result.outputPath}>
              Output: {result.outputPath}
            </div>

            {result.warnings.length > 0 && (
              <div className="banner warning" style={{ fontSize: 11, flexDirection: 'column', alignItems: 'flex-start' }}>
                {result.warnings.map((w, i) => (
                  <div key={i}>&bull; {w}</div>
                ))}
              </div>
            )}

            <div
              className="list-stack"
              style={{ maxHeight: 170, overflowY: 'auto', fontSize: 11 }}
            >
              {result.plannedFiles.slice(0, 60).map((f, idx) => (
                <div key={`${f.relativePath}:${idx}`} className="list-row" style={{ padding: '4px 6px' }}>
                  <span className={actionBadgeClass(f.action)}>{actionLabel(f.action)}</span>
                  <span className="mono truncate" style={{ flex: 1 }} title={f.absolutePath}>
                    {f.relativePath}
                  </span>
                  <span className="stat-label mono">{formatBytes(f.bytesEstimate)}</span>
                </div>
              ))}
              {result.plannedFiles.length > 60 && (
                <div className="stat-label">
                  ...and {result.plannedFiles.length - 60} more planned file(s).
                </div>
              )}
            </div>

            {!result.dryRun && result.nextSteps.length > 0 && (
              <div className="banner success" style={{ fontSize: 11, flexDirection: 'column', alignItems: 'flex-start' }}>
                <strong>Next Steps:</strong>
                {result.nextSteps.map((step, i) => (
                  <div key={i}>
                    {i + 1}. {step}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn" disabled={running} onClick={onClose}>
            {result && !result.dryRun ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={!canRun}
            onClick={() => void execute(true)}
          >
            <Eye size={12} /> {running ? 'Working...' : 'Preview Plan (Dry Run)'}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canRun}
            onClick={() => void execute(false)}
          >
            <Rocket size={12} /> {running ? 'Migrating...' : 'Export / Migrate Now'}
          </button>
        </div>
      </div>
    </div>
  );
};
