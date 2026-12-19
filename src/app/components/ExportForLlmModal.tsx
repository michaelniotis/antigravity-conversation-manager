import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FileArchive,
  FileText,
  FolderOpen,
  FolderOutput,
  X,
} from 'lucide-react';
import type {
  BackupRecord,
  ConversationEntry,
  LlmExportFormat,
  LlmExportOptions,
  LlmExportPackage,
  LlmExportResult,
  LlmExportSourceKind,
  ProjectSummary,
} from '../../shared/types';
import { formatBytes } from '../utils';

export interface LlmExportModalInitialState {
  sourceKind: LlmExportSourceKind;
  targetId?: string;
  conversationIds?: string[];
  sourceFilePath?: string;
  label?: string;
}

interface ExportForLlmModalProps {
  initial: LlmExportModalInitialState;
  projects: ProjectSummary[];
  conversations: ConversationEntry[];
  backups: BackupRecord[];
  busy: boolean;
  onClose: () => void;
  onRunExport: (options: LlmExportOptions) => Promise<LlmExportResult>;
  onOpenExportPath?: (targetPath: string, action: 'open' | 'reveal') => Promise<void>;
}

function formatTokensApprox(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '~0';
  if (tokens >= 1_000_000) return `~${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `~${Math.round(tokens / 1_000)}K`;
  return `~${tokens}`;
}

function suggestFolderSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'Antigravity-Export';
}

export const ExportForLlmModal: React.FC<ExportForLlmModalProps> = ({
  initial,
  projects,
  conversations,
  backups,
  busy,
  onClose,
  onRunExport,
  onOpenExportPath,
}) => {
  const realProjects = useMemo(
    () => projects.filter((p) => !p.isVirtual),
    [projects],
  );
  const existingBackups = useMemo(
    () => backups.filter((b) => b.fileStillExists),
    [backups],
  );
  const uniqueConversations = useMemo(() => {
    const map = new Map<string, ConversationEntry>();
    for (const c of conversations) {
      const existing = map.get(c.id);
      if (
        !existing ||
        (existing.source !== 'antigravity' &&
          (c.source === 'antigravity' ||
            (existing.source === 'orphan' && c.source === 'antigravity-cli')))
      ) {
        map.set(c.id, c);
      }
    }
    return Array.from(map.values());
  }, [conversations]);

  const [sourceKind, setSourceKind] = useState<LlmExportSourceKind>(initial.sourceKind);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    initial.sourceKind === 'project' && initial.targetId
      ? initial.targetId
      : realProjects[0]?.id || projects[0]?.id || '',
  );
  const [selectedConversationId, setSelectedConversationId] = useState<string>(
    initial.sourceKind === 'conversation' && initial.targetId
      ? initial.targetId
      : uniqueConversations.find((c) => !c.isGarbageStub)?.id || uniqueConversations[0]?.id || '',
  );
  const [bulkIds] = useState<string[]>(initial.conversationIds ?? []);
  const [sourceFilePath, setSourceFilePath] = useState<string>(
    initial.sourceFilePath ||
      (initial.sourceKind === 'backup_archive' ? existingBackups[0]?.archivePath || '' : ''),
  );

  const [format, setFormat] = useState<LlmExportFormat>('single_markdown');
  const [outputPackage, setOutputPackage] = useState<LlmExportPackage>('folder');
  const [outputDir, setOutputDir] = useState<string>('');

  // 4 core content toggles
  const [includeHandoffHeader, setIncludeHandoffHeader] = useState<boolean>(true);
  const [includeBrainArtifacts, setIncludeBrainArtifacts] = useState<boolean>(true);
  const [includeProjectRules, setIncludeProjectRules] = useState<boolean>(true);
  const [includeToolSummaries, setIncludeToolSummaries] = useState<boolean>(false);

  // Project-only optional filters
  const [includeArchived, setIncludeArchived] = useState<boolean>(false);
  const [includeSubagents, setIncludeSubagents] = useState<boolean>(false);

  const [runningMode, setRunningMode] = useState<'preview' | 'export' | null>(null);
  const running = runningMode !== null;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<LlmExportResult | null>(null);
  const [resultConfigKey, setResultConfigKey] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const currentConfigKey = useMemo(
    () =>
      JSON.stringify({
        sourceKind,
        selectedProjectId,
        selectedConversationId,
        bulkIds,
        sourceFilePath: sourceFilePath.trim(),
        format,
        outputPackage,
        outputDir: outputDir.trim(),
        includeHandoffHeader,
        includeBrainArtifacts,
        includeProjectRules,
        includeToolSummaries,
        includeArchived,
        includeSubagents,
      }),
    [
      sourceKind,
      selectedProjectId,
      selectedConversationId,
      bulkIds,
      sourceFilePath,
      format,
      outputPackage,
      outputDir,
      includeHandoffHeader,
      includeBrainArtifacts,
      includeProjectRules,
      includeToolSummaries,
      includeArchived,
      includeSubagents,
    ],
  );

  const isPreviewValid = Boolean(
    result && result.dryRun && resultConfigKey === currentConfigKey,
  );
  const isExportComplete = Boolean(
    result && !result.dryRun && resultConfigKey === currentConfigKey,
  );
  const isPreviewStale = Boolean(
    result && result.dryRun && resultConfigKey !== currentConfigKey,
  );

  useEffect(() => {
    setErrorMsg(null);
    setCopied(false);
  }, [currentConfigKey]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !running) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, running]);

  const activeStep: 1 | 2 | 3 = isExportComplete ? 3 : isPreviewValid ? 2 : 1;

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );
  const selectedConversation = useMemo(
    () => uniqueConversations.find((c) => c.id === selectedConversationId) ?? null,
    [uniqueConversations, selectedConversationId],
  );

  const subtitle = useMemo(() => {
    if (sourceKind === 'project') {
      if (!selectedProject) return 'Source: Project';
      const count = selectedProject.nonGarbageConversationCount ?? selectedProject.conversationCount;
      return `Source: Project · ${selectedProject.name} (${count} conversation${count === 1 ? '' : 's'})`;
    }
    if (sourceKind === 'conversation') {
      return selectedConversation
        ? `Source: Conversation · ${selectedConversation.title}`
        : 'Source: Conversation';
    }
    if (sourceKind === 'conversations_bulk') {
      return `Source: Bulk Selection · ${bulkIds.length} conversation${bulkIds.length === 1 ? '' : 's'}`;
    }
    const base = sourceFilePath.trim().split(/[\\/]/).pop();
    return base
      ? `Source: Backup Archive · ${base}`
      : 'Source: Backup Archive (.zip / .tar.gz)';
  }, [sourceKind, selectedProject, selectedConversation, bulkIds.length, sourceFilePath]);

  const destinationPlaceholder = useMemo(() => {
    const label =
      sourceKind === 'project'
        ? selectedProject?.name || 'Project'
        : sourceKind === 'conversation'
          ? selectedConversation?.title || 'Conversation'
          : sourceKind === 'conversations_bulk'
            ? `Bulk-${bulkIds.length}-Chats`
            : 'Backup-Export';
    return `D:\\Exports\\LLM\\${suggestFolderSlug(label).slice(0, 36)}`;
  }, [sourceKind, selectedProject, selectedConversation, bulkIds.length]);

  const sourceValid = useMemo(() => {
    if (sourceKind === 'project') return Boolean(selectedProjectId);
    if (sourceKind === 'conversation') return Boolean(selectedConversationId);
    if (sourceKind === 'conversations_bulk') return bulkIds.length > 0;
    return Boolean(sourceFilePath.trim());
  }, [sourceKind, selectedProjectId, selectedConversationId, bulkIds.length, sourceFilePath]);

  const canPreview = sourceValid && Boolean(outputDir.trim());

  const buildOptions = (dryRun: boolean): LlmExportOptions => ({
    sourceKind,
    format,
    outputPackage,
    targetId:
      sourceKind === 'project'
        ? selectedProjectId
        : sourceKind === 'conversation'
          ? selectedConversationId
          : undefined,
    conversationIds: sourceKind === 'conversations_bulk' ? bulkIds : undefined,
    sourceFilePath: sourceKind === 'backup_archive' ? sourceFilePath.trim() : undefined,
    outputDir: outputDir.trim(),
    includeHandoffHeader,
    includeBrainArtifacts,
    includeProjectRules,
    includeToolSummaries,
    includeArchived: sourceKind === 'project' ? includeArchived : undefined,
    includeSubagents: sourceKind === 'project' ? includeSubagents : undefined,
    dryRun,
  });

  const handleRun = async (dryRun: boolean) => {
    if (!canPreview) return;
    if (!dryRun && !isPreviewValid) return;
    setRunningMode(dryRun ? 'preview' : 'export');
    setErrorMsg(null);
    setCopied(false);
    const snapshotKey = currentConfigKey;
    try {
      const res = await onRunExport(buildOptions(dryRun));
      setResult(res);
      setResultConfigKey(snapshotKey);
    } catch (err) {
      setErrorMsg((err as Error).message || 'Export failed.');
    } finally {
      setRunningMode(null);
    }
  };

  const handleCopy = async () => {
    if (!result?.copyableText) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(result.copyableText);
        setCopied(true);
        return;
      }
    } catch {
      // fall through to textarea copy fallback
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = result.copyableText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) {
        setCopied(true);
        return;
      }
    } catch {
      // ignore fallback error
    }
    setErrorMsg('Clipboard access is unavailable in this host view.');
  };

  const formatCards: Array<{
    id: LlmExportFormat;
    title: string;
    desc: string;
  }> = [
    {
      id: 'single_markdown',
      title: 'Single Markdown (.md)',
      desc: 'One portable file for instant upload or paste into any LLM',
    },
    {
      id: 'flat_markdown',
      title: 'Flat Folder (.md files)',
      desc: 'Separate numbered Markdown files ready for multi-file upload',
    },
    {
      id: 'json',
      title: 'Structured JSON (.json)',
      desc: 'Machine-readable turns, metadata & artifacts for tools/APIs',
    },
  ];

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!running) onClose();
      }}
    >
      <div
        className="modal-box"
        style={{ maxWidth: 780, gap: 12 }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <FolderOutput size={20} style={{ color: 'var(--fg-info)', flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>Export for LLM</div>
              <div className="stat-label truncate">{subtitle}</div>
            </div>
          </div>
          <button
            type="button"
            className="btn sm"
            aria-label="Close Export for LLM modal"
            disabled={running}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        {/* Step progression bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: '7px 10px',
            borderRadius: 6,
            background: 'var(--bg-1)',
            border: '1px solid var(--border-2)',
            fontSize: 12,
          }}
        >
          <span
            style={{
              fontWeight: activeStep === 1 ? 700 : 500,
              color: activeStep === 1 ? 'var(--fg-info)' : 'var(--fg-2)',
            }}
          >
            1. Configure
          </span>
          <span style={{ color: 'var(--fg-3)' }}>&rarr;</span>
          <span
            style={{
              fontWeight: activeStep === 2 ? 700 : 500,
              color: activeStep === 2 ? 'var(--fg-info)' : 'var(--fg-2)',
            }}
          >
            2. Preview (Dry Run)
          </span>
          <span style={{ color: 'var(--fg-3)' }}>&rarr;</span>
          <span
            style={{
              fontWeight: activeStep === 3 ? 700 : 500,
              color: activeStep === 3 ? 'var(--fg-success)' : 'var(--fg-2)',
            }}
          >
            3. Export
          </span>
        </div>

        {/* Source selector */}
        <div className="list-stack" style={{ gap: 8 }}>
          <div className="toolbar" style={{ gap: 6 }}>
            <button
              type="button"
              className={`btn sm ${sourceKind === 'project' ? 'primary' : ''}`}
              disabled={running}
              onClick={() => setSourceKind('project')}
            >
              {sourceKind === 'project' ? '● ' : ''}Live Project
            </button>
            <button
              type="button"
              className={`btn sm ${sourceKind === 'conversation' ? 'primary' : ''}`}
              disabled={running}
              onClick={() => setSourceKind('conversation')}
            >
              {sourceKind === 'conversation' ? '● ' : ''}Conversation
            </button>
            {bulkIds.length > 0 && (
              <button
                type="button"
                className={`btn sm ${sourceKind === 'conversations_bulk' ? 'primary' : ''}`}
                disabled={running}
                onClick={() => setSourceKind('conversations_bulk')}
              >
                {sourceKind === 'conversations_bulk' ? '● ' : ''}Bulk Selection ({bulkIds.length})
              </button>
            )}
            <button
              type="button"
              className={`btn sm ${sourceKind === 'backup_archive' ? 'primary' : ''}`}
              disabled={running}
              onClick={() => setSourceKind('backup_archive')}
            >
              {sourceKind === 'backup_archive' ? '● ' : ''}From Backup (.zip/.tar.gz)
            </button>
          </div>

          {sourceKind === 'project' && (
            <div className="list-stack" style={{ gap: 6 }}>
              <select
                className="select"
                value={selectedProjectId}
                disabled={running}
                onChange={(e) => setSelectedProjectId(e.target.value)}
              >
                {projects.map((p) => {
                  const cnt = p.nonGarbageConversationCount ?? p.conversationCount;
                  return (
                    <option key={p.id} value={p.id}>
                      {p.name} ({cnt} conversation{cnt === 1 ? '' : 's'})
                    </option>
                  );
                })}
              </select>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 11.5, color: 'var(--fg-2)' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={includeArchived}
                    disabled={running}
                    onChange={(e) => setIncludeArchived(e.target.checked)}
                  />
                  Include archived conversations
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={includeSubagents}
                    disabled={running}
                    onChange={(e) => setIncludeSubagents(e.target.checked)}
                  />
                  Include subagent conversations
                </label>
              </div>
            </div>
          )}

          {sourceKind === 'conversation' && (
            <select
              className="select"
              value={selectedConversationId}
              disabled={running}
              onChange={(e) => setSelectedConversationId(e.target.value)}
            >
              {uniqueConversations
                .filter((c) => !c.isGarbageStub || c.id === selectedConversationId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    [{c.projectName}] {c.title} ({c.stepCount} steps)
                  </option>
                ))}
            </select>
          )}

          {sourceKind === 'conversations_bulk' && (
            <div className="banner info" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
              <span>
                Exporting {bulkIds.length} selected conversation{bulkIds.length === 1 ? '' : 's'} together.
              </span>
            </div>
          )}

          {sourceKind === 'backup_archive' && (
            <div className="list-stack" style={{ gap: 6 }}>
              {existingBackups.length > 0 && (
                <select
                  className="select"
                  value={
                    existingBackups.some((b) => b.archivePath === sourceFilePath)
                      ? sourceFilePath
                      : ''
                  }
                  disabled={running}
                  onChange={(e) => {
                    if (e.target.value) setSourceFilePath(e.target.value);
                  }}
                >
                  <option value="">Select a saved backup archive...</option>
                  {existingBackups.map((b) => (
                    <option key={b.id} value={b.archivePath}>
                      [{b.kind}] {b.targetName} ({b.format} · {formatBytes(b.bytes)})
                    </option>
                  ))}
                </select>
              )}
              <input
                className="input mono"
                placeholder="Path to .zip or .tar.gz backup archive..."
                value={sourceFilePath}
                disabled={running}
                onChange={(e) => setSourceFilePath(e.target.value)}
              />
            </div>
          )}
        </div>

        {/* Output Format 3-Card Selector */}
        <div className="list-stack" style={{ gap: 6 }}>
          <div className="stat-label" style={{ fontWeight: 600 }}>
            Output Format
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
              gap: 8,
            }}
          >
            {formatCards.map((card) => {
              const active = format === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  disabled={running}
                  onClick={() => setFormat(card.id)}
                  style={{
                    textAlign: 'left',
                    padding: '10px 11px',
                    borderRadius: 6,
                    cursor: running ? 'not-allowed' : 'pointer',
                    background: active ? 'var(--bg-info)' : 'var(--bg-1)',
                    border: active ? '1.5px solid var(--ring)' : '1px solid var(--border-2)',
                    color: 'var(--fg-1)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span style={{ fontWeight: 700, fontSize: 12.5 }}>{card.title}</span>
                    {active && (
                      <span
                        className="badge info"
                        style={{ fontSize: 9.5, padding: '1px 5px', fontWeight: 700 }}
                      >
                        ACTIVE
                      </span>
                    )}
                  </div>
                  <span className="stat-label" style={{ lineHeight: 1.35 }}>
                    {card.desc}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Content to Include (4 Core Toggles) */}
        <div className="list-stack" style={{ gap: 6 }}>
          <div className="stat-label" style={{ fontWeight: 600 }}>
            Content to Include
          </div>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px 16px',
              fontSize: 12,
            }}
          >
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeHandoffHeader}
                disabled={running}
                onChange={(e) => setIncludeHandoffHeader(e.target.checked)}
              />
              Generic LLM Handoff Header
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeBrainArtifacts}
                disabled={running}
                onChange={(e) => setIncludeBrainArtifacts(e.target.checked)}
              />
              Brain Plans &amp; Artifacts (.md)
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeProjectRules}
                disabled={running}
                onChange={(e) => setIncludeProjectRules(e.target.checked)}
              />
              Project Rules &amp; Skills
            </label>
            <label
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
              title="Leave unchecked for clean User/Assistant Q&A without tool call annotations"
            >
              <input
                type="checkbox"
                checked={includeToolSummaries}
                disabled={running}
                onChange={(e) => setIncludeToolSummaries(e.target.checked)}
              />
              Tool Call Summaries (off = Clean Q&amp;A)
            </label>
          </div>
        </div>

        {/* Destination Folder (required) + Folder / .zip toggle */}
        <div className="list-stack" style={{ gap: 5 }}>
          <label className="stat-label" style={{ fontWeight: 600 }}>
            Destination Folder (required):
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
            <input
              className="input mono"
              style={{ flex: 1 }}
              placeholder={destinationPlaceholder}
              value={outputDir}
              disabled={running}
              onChange={(e) => setOutputDir(e.target.value)}
            />
            <div
              style={{
                display: 'inline-flex',
                borderRadius: 6,
                overflow: 'hidden',
                border: '1px solid var(--border-1)',
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                className={`btn sm ${outputPackage === 'folder' ? 'primary' : ''}`}
                style={{ border: 'none', borderRadius: 0, padding: '5px 12px' }}
                disabled={running}
                onClick={() => setOutputPackage('folder')}
              >
                Folder
              </button>
              <button
                type="button"
                className={`btn sm ${outputPackage === 'zip' ? 'primary' : ''}`}
                style={{
                  border: 'none',
                  borderLeft: '1px solid var(--border-1)',
                  borderRadius: 0,
                  padding: '5px 12px',
                }}
                disabled={running}
                onClick={() => setOutputPackage('zip')}
              >
                <FileArchive size={12} /> .zip
              </button>
            </div>
          </div>
        </div>

        {/* Error banner */}
        {errorMsg && (
          <div
            className="banner danger"
            style={{ justifyContent: 'flex-start', alignItems: 'flex-start' }}
          >
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
            <span style={{ minWidth: 0, wordBreak: 'break-word' }}>{errorMsg}</span>
          </div>
        )}

        {/* Stale preview warning */}
        {isPreviewStale && (
          <div className="banner warning" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
            <span>
              Settings changed since the last preview. Run <strong>Preview Export (Dry Run)</strong> again before exporting.
            </span>
          </div>
        )}

        {/* Dry-Run Preview Panel */}
        {isPreviewValid && result && (
          <div
            className="card"
            style={{
              background: 'var(--bg-1)',
              borderColor: 'var(--fg-success)',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                fontWeight: 700,
                color: 'var(--fg-success)',
              }}
            >
              <span>DRY-RUN PREVIEW READY</span>
              <span>&middot;</span>
              <span>
                {result.conversationsExported} chat{result.conversationsExported === 1 ? '' : 's'}
              </span>
              <span>&middot;</span>
              <span>
                {result.turnsExported} turn{result.turnsExported === 1 ? '' : 's'}
              </span>
              <span>&middot;</span>
              <span>
                {result.artifactsExported} artifact{result.artifactsExported === 1 ? '' : 's'}
              </span>
              <span>&middot;</span>
              <span>{formatTokensApprox(result.estimatedTokens)} est. tokens</span>
              <span>&middot;</span>
              <span>0 files written yet</span>
            </div>

            <div
              className="list-stack"
              style={{ maxHeight: 165, overflowY: 'auto', gap: 4 }}
            >
              {result.plannedFiles.map((f) => (
                <div
                  key={f.relativePath}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11.5,
                    padding: '3px 6px',
                    borderRadius: 4,
                    background: 'var(--bg-2)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span
                      className={`badge ${f.action === 'create' ? 'success' : 'warning'}`}
                      style={{ fontSize: 10, padding: '1px 5px', flexShrink: 0 }}
                    >
                      {f.action === 'create' ? '[CREATE]' : '[BACKUP+OVERWRITE]'}
                    </span>
                    <span className="mono truncate">{f.relativePath}</span>
                  </div>
                  <span className="stat-label tabular" style={{ flexShrink: 0 }}>
                    {formatBytes(f.bytesEstimate)}
                  </span>
                </div>
              ))}
            </div>

            {result.warnings.length > 0 && (
              <div className="list-stack" style={{ gap: 3 }}>
                {result.warnings.map((w, i) => (
                  <div key={i} className="stat-label" style={{ color: 'var(--fg-warning)' }}>
                    &bull; {w}
                  </div>
                ))}
              </div>
            )}

            <div className="stat-label">
              Review the preview above, then click <strong>Export Now</strong> to write files into{' '}
              <span className="mono">{result.outputDir}</span>.
            </div>
          </div>
        )}

        {/* Export Complete Panel */}
        {isExportComplete && result && (
          <div
            className="card"
            style={{
              background: 'var(--bg-success)',
              borderColor: 'var(--fg-success)',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontWeight: 700,
                color: 'var(--fg-success)',
              }}
            >
              <CheckCircle2 size={15} />
              <span>
                Export complete &middot; {result.conversationsExported} chat
                {result.conversationsExported === 1 ? '' : 's'} &middot; {result.turnsExported}{' '}
                turn{result.turnsExported === 1 ? '' : 's'} &middot; {result.artifactsExported}{' '}
                artifact{result.artifactsExported === 1 ? '' : 's'} &middot;{' '}
                {formatTokensApprox(result.estimatedTokens)} est. tokens
              </span>
            </div>
            <div className="mono truncate" style={{ fontSize: 11.5 }} title={result.outputPath}>
              {result.outputPath}
            </div>
            {result.warnings.length > 0 && (
              <div className="list-stack" style={{ gap: 3 }}>
                {result.warnings.map((w, i) => (
                  <div key={i} className="stat-label" style={{ color: 'var(--fg-warning)' }}>
                    &bull; {w}
                  </div>
                ))}
              </div>
            )}
            <div className="toolbar" style={{ gap: 8 }}>
              {result.primaryFilePath && onOpenExportPath && (
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => void onOpenExportPath(result.primaryFilePath!, 'open')}
                >
                  <FileText size={12} /> {result.archivePath ? 'Open .zip' : 'Open File'}
                </button>
              )}
              {result.copyableText && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => void handleCopy()}
                >
                  <Copy size={12} /> {copied ? 'Copied!' : 'Copy to Clipboard'}
                </button>
              )}
              {onOpenExportPath && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    const revealTarget =
                      result.archivePath ||
                      (result.format !== 'flat_markdown' && result.primaryFilePath) ||
                      result.outputDir;
                    void onOpenExportPath(revealTarget, 'reveal');
                  }}
                >
                  <FolderOpen size={12} /> Reveal Folder <ExternalLink size={11} />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Default hint when no preview has run yet */}
        {!isPreviewValid && !isExportComplete && !isPreviewStale && !errorMsg && (
          <div className="banner info" style={{ fontSize: 12, justifyContent: 'flex-start' }}>
            <span>
              Choose a destination folder and click <strong>Preview Export (Dry Run)</strong> to inspect planned files and token estimate before writing to disk.
            </span>
          </div>
        )}

        {/* Footer Action Buttons */}
        <div className="toolbar" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            className="btn"
            disabled={running}
            onClick={onClose}
          >
            {isExportComplete ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || running || !canPreview}
            title={
              !sourceValid
                ? 'Select a valid export source first'
                : !outputDir.trim()
                  ? 'Enter a Destination Folder first'
                  : 'Preview planned files and token estimate without writing to disk'
            }
            onClick={() => void handleRun(true)}
          >
            <Eye size={13} /> {runningMode === 'preview' ? 'Previewing...' : 'Preview Export (Dry Run)'}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy || running || !isPreviewValid}
            title={
              !isPreviewValid
                ? 'Run Preview Export (Dry Run) for the current settings first'
                : 'Write the previewed export files to your chosen destination folder'
            }
            onClick={() => void handleRun(false)}
          >
            {runningMode === 'export' ? 'Exporting...' : 'Export Now'}
          </button>
        </div>
      </div>
    </div>
  );
};
