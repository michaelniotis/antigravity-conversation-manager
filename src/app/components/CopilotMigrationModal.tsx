import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileArchive,
  FileText,
  FolderOutput,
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
  ) => Promise<{ matches: VsCodeWorkspaceMatch[]; vsCodeRunning: boolean }>;
  onOpenFile?: (filePath: string) => Promise<void>;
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
  onOpenFile,
}) => {
  const realProjects = useMemo(() => projects.filter((p) => !p.isVirtual), [projects]);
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
  const [targetWorkspacePath, setTargetWorkspacePath] = useState<string>(
    initial.workspacePath || '',
  );
  const [vsCodeStorageDir, setVsCodeStorageDir] = useState<string>('');
  const [vsCodeMatches, setVsCodeMatches] = useState<VsCodeWorkspaceMatch[]>([]);
  const [vsCodeRunning, setVsCodeRunning] = useState<boolean>(false);
  const [detectingVsCode, setDetectingVsCode] = useState<boolean>(false);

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

  // Keep targetWorkspacePath synced when user picks another project/conversation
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
  }, [sourceKind, selectedProjectId, selectedConversationId, bulkIds, projects, conversations, initial.workspacePath]);

  const effectiveWorkspacePath = targetWorkspacePath.trim() || inferredWorkspacePath;

  // Auto-detect VS Code workspaceStorage when Direct VS Code mode is chosen
  useEffect(() => {
    if (targetPlatform !== 'vscode_copilot' || deliveryMode !== 'direct_vscode_storage') {
      return;
    }
    let cancelled = false;
    setDetectingVsCode(true);
    onDetectVsCodeWorkspaces(effectiveWorkspacePath || undefined)
      .then((res) => {
        if (cancelled) return;
        setVsCodeMatches(res.matches);
        setVsCodeRunning(res.vsCodeRunning);
        if (res.matches.length > 0) {
          setVsCodeStorageDir((prev) =>
            prev && res.matches.some((m) => m.storageDir === prev)
              ? prev
              : res.matches[0].storageDir,
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVsCodeMatches([]);
        }
      })
      .finally(() => {
        if (!cancelled) setDetectingVsCode(false);
      });
    return () => {
      cancelled = true;
    };
  }, [targetPlatform, deliveryMode, effectiveWorkspacePath, onDetectVsCodeWorkspaces]);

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
      targetWorkspacePath: effectiveWorkspacePath || undefined,
      vsCodeStorageDir:
        effectiveDelivery === 'direct_vscode_storage' && vsCodeStorageDir.trim()
          ? vsCodeStorageDir.trim()
          : undefined,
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
    if (running || busy) return false;
    if (sourceKind === 'project') return Boolean(selectedProjectId);
    if (sourceKind === 'conversation') return Boolean(selectedConversationId);
    if (sourceKind === 'conversations_bulk') return bulkIds.length > 0;
    return Boolean(sourceFilePath.trim());
  }, [running, busy, sourceKind, selectedProjectId, selectedConversationId, bulkIds.length, sourceFilePath]);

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
        style={{ maxWidth: 820, maxHeight: '90vh', overflowY: 'auto' }}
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
                Chat v3 <code>.json</code> + <code>.github/</code> instructions, skills &amp; prompts + optional <code>workspaceStorage</code> injection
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
                Knowledge pack + <code>&lt;=8,000</code>-char System Instructions + chunked Markdown for Notebooks, Copilot Studio &amp; OneDrive/SharePoint
              </div>
            </button>
          </div>
        </div>

        {/* Delivery Mode */}
        {targetPlatform === 'vscode_copilot' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span className="stat-label">Delivery Mode</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="copilotDelivery"
                  checked={deliveryMode === 'portable_export'}
                  onChange={() => {
                    setDeliveryMode('portable_export');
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
                    setResult(null);
                  }}
                />
                Direct Workspace (<code>.github/</code> merge + <code>.bak</code>)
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
                Direct + VS Code <code>workspaceStorage</code> Injection
              </label>
            </div>

            {(deliveryMode === 'direct_workspace' || deliveryMode === 'direct_vscode_storage') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="stat-label">Target Workspace Folder (writes .github/ &amp; .copilot-handoff/)</label>
                <input
                  className="input mono"
                  placeholder={inferredWorkspacePath || 'Enter target project folder path...'}
                  value={targetWorkspacePath}
                  onChange={(e) => {
                    setTargetWorkspacePath(e.target.value);
                    setResult(null);
                  }}
                />
                <div className="banner info" style={{ fontSize: 12 }}>
                  Existing <code>.github/copilot-instructions.md</code> is preserved using idempotent markers with an automatic <code>.bak-*</code> backup.
                </div>
              </div>
            )}

            {deliveryMode === 'direct_vscode_storage' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {vsCodeRunning && (
                  <div className="banner warning" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={14} />
                    <span>
                      <strong>VS Code appears to be running.</strong> Close Visual Studio Code before applying direct injection so <code>state.vscdb</code> is not overwritten on exit (portable <code>.copilot-chat.json</code> files are always generated too).
                    </span>
                  </div>
                )}
                <label className="stat-label">
                  VS Code <code>workspaceStorage</code> Folder {detectingVsCode ? '(scanning...)' : `(${vsCodeMatches.length} detected)`}
                </label>
                {vsCodeMatches.length > 0 && (
                  <select
                    className="select mono"
                    value={vsCodeMatches.some((m) => m.storageDir === vsCodeStorageDir) ? vsCodeStorageDir : ''}
                    onChange={(e) => {
                      setVsCodeStorageDir(e.target.value);
                      setResult(null);
                    }}
                  >
                    {vsCodeMatches.map((m) => (
                      <option key={m.storageDir} value={m.storageDir}>
                        [{m.edition.toUpperCase()}] {m.workspacePath} ({m.existingSessionCount} chats) — {m.storageDir}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  className="input mono"
                  placeholder="Optional override: %APPDATA%\Code\User\workspaceStorage\<hash>"
                  value={vsCodeStorageDir}
                  onChange={(e) => {
                    setVsCodeStorageDir(e.target.value);
                    setResult(null);
                  }}
                />
              </div>
            )}
          </div>
        ) : (
          <div className="banner info" style={{ fontSize: 12 }}>
            Generates <code>00_COPILOT_STUDIO_INSTRUCTIONS.md</code> (&le;8,000 chars), <code>01_HANDOFF_BRIEF.md</code>, and semantic Markdown under <code>knowledge/</code>. Tip: set Output Path to a local synced <strong>OneDrive / SharePoint</strong> folder for instant M365 Copilot access.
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
          <div className="banner danger" style={{ fontSize: 12 }}>
            {errorMsg}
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
              <div className="banner warning" style={{ fontSize: 11 }}>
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
              <div className="banner success" style={{ fontSize: 11 }}>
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
