import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  CheckSquare,
  FileText,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
} from 'lucide-react';
import type {
  ArchiveMode,
  ArchivedManifestRecord,
  ArtifactCategory,
  ArtifactItem,
  ProjectSummary,
} from '../../shared/types';
import { formatBytes, formatTimeAgo } from '../utils';

interface ArtifactsTabProps {
  artifacts: ArtifactItem[];
  manifest: ArchivedManifestRecord[];
  projects: ProjectSummary[];
  defaultMode: ArchiveMode;
  initialProjectId?: string;
  initialConversationId?: string;
  busy: boolean;
  onArchiveSelected: (
    artifactIds: string[],
    mode: ArchiveMode,
    allowActive: boolean,
  ) => Promise<void>;
  onRestoreRecord: (recordId: string) => Promise<void>;
  onOpenFile: (filePath: string) => Promise<void>;
  onScanScoped?: (opts: { projectId?: string; conversationId?: string }) => Promise<void>;
}

export const ArtifactsTab: React.FC<ArtifactsTabProps> = ({
  artifacts,
  manifest,
  projects,
  defaultMode,
  initialProjectId,
  initialConversationId,
  busy,
  onArchiveSelected,
  onRestoreRecord,
  onOpenFile,
  onScanScoped,
}) => {
  const [subTab, setSubTab] = useState<'active' | 'manifest'>('active');
  const [projectFilter, setProjectFilter] = useState<string>(initialProjectId || 'ALL');
  const [convFilter, setConvFilter] = useState<string>(initialConversationId || '');
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const [query, setQuery] = useState<string>('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<ArchiveMode>(defaultMode);
  const [allowActive, setAllowActive] = useState<boolean>(false);

  useEffect(() => {
    if (initialProjectId !== undefined) setProjectFilter(initialProjectId || 'ALL');
    if (initialConversationId !== undefined) setConvFilter(initialConversationId || '');
  }, [initialProjectId, initialConversationId]);

  const filteredArtifacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    const cf = convFilter.trim().toLowerCase();
    return artifacts.filter((a) => {
      if (projectFilter !== 'ALL' && a.projectId !== projectFilter) return false;
      if (catFilter !== 'ALL' && a.category !== (catFilter as ArtifactCategory)) return false;
      if (cf && !a.conversationId.toLowerCase().includes(cf)) return false;
      if (q) {
        const hay = `${a.name} ${a.relativePath} ${a.projectName} ${a.conversationTitle}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [artifacts, projectFilter, catFilter, convFilter, query]);

  const selectedBytes = useMemo(
    () =>
      filteredArtifacts
        .filter((a) => selectedIds.has(a.id))
        .reduce((sum, a) => sum + a.bytes, 0),
    [filteredArtifacts, selectedIds],
  );

  const toggleId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    const eligible = filteredArtifacts.filter((a) => !a.isProtected && !a.isSymlink);
    setSelectedIds(new Set(eligible.map((a) => a.id)));
  };

  const selectHeavy = () => {
    const heavy = filteredArtifacts.filter(
      (a) => !a.isProtected && !a.isSymlink && a.bytes >= 512 * 1024,
    );
    setSelectedIds(new Set(heavy.map((a) => a.id)));
  };

  return (
    <div className="list-stack" style={{ gap: 12 }}>
      <div className="card">
        <div className="toolbar" style={{ justifyContent: 'space-between' }}>
          <div className="nav-tabs">
            <button
              className={`nav-tab ${subTab === 'active' ? 'active' : ''}`}
              onClick={() => setSubTab('active')}
            >
              Brain &amp; Recordings ({artifacts.length})
            </button>
            <button
              className={`nav-tab ${subTab === 'manifest' ? 'active' : ''}`}
              onClick={() => setSubTab('manifest')}
            >
              Skill Vault Manifest ({manifest.length})
            </button>
          </div>
          {subTab === 'active' && (
            <div className="toolbar">
              <select
                className="select"
                value={mode}
                onChange={(e) => setMode(e.target.value as ArchiveMode)}
              >
                <option value="move_index">Move + Clean Index Record</option>
                <option value="copy_only">Copy / Export Only</option>
                <option value="move_symlink">Move + Symlink Back</option>
              </select>
              <button
                className="btn primary"
                disabled={busy || selectedIds.size === 0}
                onClick={async () => {
                  await onArchiveSelected(Array.from(selectedIds), mode, allowActive);
                  setSelectedIds(new Set());
                }}
              >
                <Archive size={13} /> Archive ({selectedIds.size} &middot; {formatBytes(selectedBytes)})
              </button>
            </div>
          )}
        </div>

        {subTab === 'active' && (
          <>
            <div className="toolbar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 160 }}>
                <Search size={14} />
                <input
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="Filter artifact filename or path..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <select
                className="select"
                value={projectFilter}
                onChange={(e) => {
                  const nextProj = e.target.value;
                  setProjectFilter(nextProj);
                  if (onScanScoped) {
                    void onScanScoped({
                      projectId: nextProj !== 'ALL' ? nextProj : undefined,
                      conversationId: convFilter.trim() || undefined,
                    });
                  }
                }}
              >
                <option value="ALL">All Projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                className="select"
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
              >
                <option value="ALL">All Types</option>
                <option value="plan">Plans (.md)</option>
                <option value="script">Scripts (scratch/)</option>
                <option value="screenshot">Screenshots</option>
                <option value="recording">Browser Recordings</option>
                <option value="upload">User Uploads</option>
              </select>
              <input
                className="input mono"
                style={{ width: 150 }}
                placeholder="Conversation UUID..."
                value={convFilter}
                onChange={(e) => setConvFilter(e.target.value)}
              />
              {onScanScoped && (
                <button
                  className="btn sm"
                  type="button"
                  disabled={busy}
                  title="Rescan all artifacts matching the selected project/conversation scope (no 250-item overview limit)"
                  onClick={() =>
                    void onScanScoped({
                      projectId: projectFilter !== 'ALL' ? projectFilter : undefined,
                      conversationId: convFilter.trim() || undefined,
                    })
                  }
                >
                  <RefreshCw size={12} /> Load Full Scope
                </button>
              )}
            </div>
            <div className="toolbar" style={{ justifyContent: 'space-between' }}>
              <div className="toolbar">
                <button className="btn sm" onClick={selectAllVisible}>
                  Select All Visible
                </button>
                <button className="btn sm" onClick={selectHeavy}>
                  Select Heavy (&ge; 512 KB)
                </button>
                {selectedIds.size > 0 && (
                  <button className="btn sm" onClick={() => setSelectedIds(new Set())}>
                    Clear Selection
                  </button>
                )}
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={allowActive}
                  onChange={(e) => setAllowActive(e.target.checked)}
                />
                Allow archiving active (RUN_STATE_RUNNING) conversations
              </label>
            </div>
          </>
        )}
      </div>

      {subTab === 'active' ? (
        <div className="list-stack">
          {filteredArtifacts.map((item) => {
            const checked = selectedIds.has(item.id);
            const disabled = item.isProtected || item.isSymlink;
            return (
              <div
                key={item.id}
                className={`list-row ${checked ? 'selected' : ''}`}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <button
                    className="btn sm"
                    disabled={disabled}
                    onClick={() => toggleId(item.id)}
                    aria-label="Toggle artifact selection"
                  >
                    {checked ? <CheckSquare size={14} /> : <Square size={14} />}
                  </button>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong>{item.name}</strong>
                      <span className="badge info">{item.category}</span>
                      <span className="badge">{item.projectName}</span>
                      {item.isSymlink && <span className="badge success">Symlinked</span>}
                      {item.runState === 'RUN_STATE_RUNNING' && (
                        <span className="badge warning">Running</span>
                      )}
                    </div>
                    <div className="stat-label mono truncate">
                      {item.conversationTitle} ({item.conversationId.slice(0, 8)}) &middot; {item.relativePath} &middot; {formatTimeAgo(item.modifiedAt)}
                    </div>
                  </div>
                </div>
                <div className="toolbar">
                  <span className="badge warning tabular">{formatBytes(item.bytes)}</span>
                  {item.name.endsWith('.md') && (
                    <button className="btn sm" onClick={() => onOpenFile(item.fullPath)}>
                      <FileText size={12} /> Open
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {filteredArtifacts.length === 0 && (
            <div className="card">
              <div className="stat-label">No artifacts match the active filters.</div>
            </div>
          )}
        </div>
      ) : (
        <div className="list-stack">
          {manifest.map((rec) => (
            <div key={rec.id} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>{rec.name}</strong>
                  <span className="badge info">{rec.projectName}</span>
                  <span className="badge">{rec.mode}</span>
                  {rec.restoredAt && <span className="badge success">Restored</span>}
                </div>
                <div className="stat-label mono truncate">Skill Vault: {rec.vaultPath}</div>
                <div className="stat-label mono truncate">
                  Original: {rec.originalPath} &middot; SHA-256: {rec.sha256.slice(0, 12)}...
                </div>
              </div>
              <div className="toolbar">
                <span className="badge tabular">{formatBytes(rec.bytes)}</span>
                <button
                  className="btn sm primary"
                  disabled={busy || rec.sourceStillExists}
                  onClick={() => onRestoreRecord(rec.id)}
                >
                  <RotateCcw size={12} /> {rec.sourceStillExists ? 'Exists on C:' : 'Restore'}
                </button>
              </div>
            </div>
          ))}
          {manifest.length === 0 && (
            <div className="card">
              <div className="stat-label">No archived artifacts recorded in manifest yet.</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
