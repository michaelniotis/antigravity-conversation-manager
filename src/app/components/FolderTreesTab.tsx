import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FolderTree,
  Globe,
  HardDrive,
  Link2,
  MessageSquare,
  RefreshCw,
} from 'lucide-react';
import type {
  ConversationEntry,
  FolderTreeNode,
  FolderTreeResult,
  FolderTreeScopeKind,
  ProjectSummary,
  StorageOverview,
} from '../../shared/types';
import { formatBytes } from '../utils';

interface FolderTreesTabProps {
  overview: StorageOverview;
  projects: ProjectSummary[];
  conversations: ConversationEntry[];
  busy: boolean;
  initialScopeKind?: FolderTreeScopeKind;
  initialTargetId?: string;
  initialFolderPath?: string;
  onInspectTree: (params: {
    scopeKind: FolderTreeScopeKind;
    targetId?: string;
    folderPath?: string;
    maxDepth?: number;
    hideHeavy?: boolean;
  }) => Promise<FolderTreeResult>;
  onOpenFile: (filePath: string) => Promise<void>;
  onNotify?: (kind: 'info' | 'success' | 'warning' | 'danger', text: string) => void;
}

const OPENABLE_EXT_RE = /\.(md|json|jsonl|pbtxt|txt|ts|tsx|js|mjs|cjs|py|css|html|xml|yml|yaml|log|sh|ps1)$/i;

function isOpenableFile(name: string): boolean {
  return OPENABLE_EXT_RE.test(name);
}

function nodeMatchesFilter(node: FolderTreeNode, qLower: string): boolean {
  if (!qLower) return true;
  if (
    node.name.toLowerCase().includes(qLower) ||
    node.fullPath.toLowerCase().includes(qLower) ||
    node.antigravityRole?.label.toLowerCase().includes(qLower)
  ) {
    return true;
  }
  return Boolean(node.children?.some((ch) => nodeMatchesFilter(ch, qLower)));
}

function collectDefaultExpanded(roots: FolderTreeNode[], maxExpandDepth = 1): Set<string> {
  const next = new Set<string>();
  const walk = (node: FolderTreeNode, depth: number) => {
    if (node.kind === 'dir' && depth <= maxExpandDepth) {
      next.add(node.fullPath);
      for (const ch of node.children ?? []) {
        walk(ch, depth + 1);
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return next;
}

function collectAllDirPaths(roots: FolderTreeNode[]): Set<string> {
  const next = new Set<string>();
  const walk = (node: FolderTreeNode) => {
    if (node.kind === 'dir') {
      next.add(node.fullPath);
      for (const ch of node.children ?? []) walk(ch);
    }
  };
  for (const r of roots) walk(r);
  return next;
}

function renderAsciiFromRoots(roots: FolderTreeNode[]): string {
  const lines: string[] = [];
  const walk = (node: FolderTreeNode, prefix: string, isLast: boolean, isRoot: boolean) => {
    const connector = isRoot ? '' : isLast ? '└── ' : '├── ';
    const suffix = node.kind === 'dir' ? '/' : node.symlinkTarget ? ` -> ${node.symlinkTarget}` : '';
    const roleTag = node.antigravityRole ? `  [${node.antigravityRole.label}]` : '';
    lines.push(`${prefix}${connector}${node.name}${suffix}  (${formatBytes(node.bytes)})${roleTag}`);
    const children = node.children ?? [];
    const childPrefix = isRoot ? '' : `${prefix}${isLast ? '    ' : '│   '}`;
    children.forEach((ch, idx) => {
      walk(ch, childPrefix, idx === children.length - 1 && !node.truncated, false);
    });
    if (node.truncated) {
      lines.push(`${childPrefix}└── ... (truncated)`);
    }
  };
  roots.forEach((r, idx) => {
    if (idx > 0) lines.push('');
    walk(r, '', true, true);
  });
  return lines.join('\n');
}

export const FolderTreesTab: React.FC<FolderTreesTabProps> = ({
  overview,
  projects,
  conversations,
  busy,
  initialScopeKind,
  initialTargetId,
  initialFolderPath,
  onInspectTree,
  onOpenFile,
  onNotify,
}) => {
  const [scopeKind, setScopeKind] = useState<FolderTreeScopeKind>(
    initialScopeKind ?? 'global_gemini',
  );
  const [targetId, setTargetId] = useState<string>(initialTargetId ?? '');
  const [selectedFolderPath, setSelectedFolderPath] = useState<string>(initialFolderPath ?? '');
  const [maxDepth, setMaxDepth] = useState<number>(4);
  const [hideHeavy, setHideHeavy] = useState<boolean>(true);
  const [treeFilter, setTreeFilter] = useState<string>('');
  const [convSearch, setConvSearch] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [treeResult, setTreeResult] = useState<FolderTreeResult | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());

  const realWorkspaces = useMemo(
    () => projects.filter((p) => !p.isVirtual && p.workspacePaths.length > 0),
    [projects],
  );

  const filteredConversations = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    return conversations
      .filter((c) => !c.isGarbageStub)
      .filter((c) => {
        if (!q) return true;
        return `${c.title} ${c.id} ${c.projectName} ${c.parentTitle || ''}`
          .toLowerCase()
          .includes(q);
      })
      .slice(0, 60);
  }, [conversations, convSearch]);

  const selectedWorkspaceProject = useMemo(
    () =>
      scopeKind === 'workspace' && targetId
        ? realWorkspaces.find((p) => p.id === targetId) ?? null
        : null,
    [scopeKind, targetId, realWorkspaces],
  );

  useEffect(() => {
    if (initialScopeKind) {
      setScopeKind(initialScopeKind);
      setTargetId(initialTargetId ?? '');
      setSelectedFolderPath(initialFolderPath ?? '');
    }
  }, [initialScopeKind, initialTargetId, initialFolderPath]);

  const loadTree = async (
    nextScope = scopeKind,
    nextTarget = targetId,
    nextDepth = maxDepth,
    nextHideHeavy = hideHeavy,
    nextFolderPath = selectedFolderPath,
  ) => {
    setLoading(true);
    try {
      const res = await onInspectTree({
        scopeKind: nextScope,
        targetId: nextTarget || undefined,
        folderPath: nextScope === 'workspace' && nextFolderPath ? nextFolderPath : undefined,
        maxDepth: nextDepth,
        hideHeavy: nextHideHeavy,
      });
      setTreeResult(res);
      setExpandedPaths(collectDefaultExpanded(res.roots, 1));
    } catch (err) {
      onNotify?.('danger', (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTree(scopeKind, targetId, maxDepth, hideHeavy, selectedFolderPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKind, targetId, maxDepth, hideHeavy, selectedFolderPath]);

  const toggleExpand = (fullPath: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(fullPath)) next.delete(fullPath);
      else next.add(fullPath);
      return next;
    });
  };

  const copyText = async (text: string, label: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        onNotify?.('success', `${label} copied to clipboard.`);
      } else {
        onNotify?.('info', text);
      }
    } catch {
      onNotify?.('info', text);
    }
  };

  const qLower = treeFilter.trim().toLowerCase();

  const renderNode = (node: FolderTreeNode, depth: number): React.ReactNode => {
    if (qLower && !nodeMatchesFilter(node, qLower)) return null;
    const isDir = node.kind === 'dir';
    const hasChildren = Boolean(node.children && node.children.length > 0);
    const isExpanded = Boolean(qLower) || expandedPaths.has(node.fullPath);

    const icon =
      node.kind === 'symlink' ? (
        <Link2 size={13} style={{ color: 'var(--fg-warning)', flexShrink: 0 }} />
      ) : isDir ? (
        isExpanded ? (
          <FolderOpen size={13} style={{ color: 'var(--fg-info)', flexShrink: 0 }} />
        ) : (
          <Folder size={13} style={{ color: 'var(--fg-info)', flexShrink: 0 }} />
        )
      ) : node.name.endsWith('.db') || node.name.endsWith('.pb') ? (
        <Database size={13} style={{ color: 'var(--fg-warning)', flexShrink: 0 }} />
      ) : isOpenableFile(node.name) ? (
        <FileText size={13} style={{ color: 'var(--fg-2)', flexShrink: 0 }} />
      ) : (
        <FileCode2 size={13} style={{ color: 'var(--fg-3)', flexShrink: 0 }} />
      );

    const roleToneClass = node.antigravityRole?.tone ?? 'info';

    return (
      <div key={`${depth}:${node.fullPath}`} className="tree-node">
        <div
          className="tree-row"
          style={{ paddingLeft: 6 + depth * 16 }}
          onClick={() => {
            if (isDir && hasChildren) toggleExpand(node.fullPath);
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
            {isDir && hasChildren ? (
              <button
                type="button"
                className="btn sm"
                aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
                style={{ padding: '1px 3px', minWidth: 18, height: 18 }}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(node.fullPath);
                }}
              >
                {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
              </button>
            ) : (
              <span style={{ width: 18, display: 'inline-block', flexShrink: 0 }} />
            )}
            {icon}
            <span
              className="mono truncate"
              style={{ fontWeight: isDir ? 600 : 400 }}
              title={node.fullPath}
            >
              {node.name}
              {isDir ? '/' : ''}
            </span>
            {node.symlinkTarget && (
              <span className="stat-label mono truncate" title={node.symlinkTarget}>
                &rarr; {node.symlinkTarget}
              </span>
            )}
            {node.antigravityRole && (
              <span
                className={`badge ${roleToneClass}`}
                title={node.antigravityRole.description}
                style={{ fontSize: 10, padding: '1px 6px' }}
              >
                {node.antigravityRole.label}
              </span>
            )}
          </div>

          <div className="toolbar" style={{ gap: 5, flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
            <span className="stat-label mono tabular">
              {formatBytes(node.bytes)}
              {isDir && node.itemCount > 0 ? ` (${node.itemCount})` : ''}
            </span>
            <button
              type="button"
              className="btn sm"
              title={`Copy path: ${node.fullPath}`}
              onClick={() => void copyText(node.fullPath, 'Path')}
            >
              <Copy size={11} />
            </button>
            {node.kind === 'file' && isOpenableFile(node.name) && (
              <button
                type="button"
                className="btn sm primary"
                onClick={() => void onOpenFile(node.fullPath)}
              >
                <ExternalLink size={11} /> Open
              </button>
            )}
          </div>
        </div>

        {isDir && isExpanded && hasChildren && (
          <div className="tree-children">
            {node.children!.map((ch) => renderNode(ch, depth + 1))}
            {node.truncated && (
              <div
                className="stat-label mono"
                style={{ paddingLeft: 26 + (depth + 1) * 16, paddingTop: 2, paddingBottom: 2 }}
              >
                ... (showing first 150 entries; use filter or open subfolder directly)
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="split-2">
      {/* Left Sidebar: Target Scope Picker */}
      <div className="list-stack" style={{ gap: 10, alignSelf: 'start' }}>
        <div className="card">
          <div className="card-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Globe size={14} /> Global (Personal)
            </span>
          </div>
          <div className="list-stack">
            <button
              type="button"
              className={`list-row ${scopeKind === 'global_gemini' ? 'selected' : ''}`}
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
              onClick={() => {
                setScopeKind('global_gemini');
                setTargetId('');
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="truncate" style={{ fontWeight: 600 }}>~/.gemini (Personal Root)</div>
                <div className="stat-label mono truncate">{overview.geminiRoot}</div>
              </div>
              <span className="badge info tabular">
                {formatBytes(overview.totalGeminiTrackedBytes)}
              </span>
            </button>

            <button
              type="button"
              className={`list-row ${scopeKind === 'global_antigravity' ? 'selected' : ''}`}
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
              onClick={() => {
                setScopeKind('global_antigravity');
                setTargetId('');
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="truncate" style={{ fontWeight: 600 }}>Antigravity GUI Data</div>
                <div className="stat-label mono truncate">brain/, conversations/, annotations/</div>
              </div>
            </button>

            <button
              type="button"
              className={`list-row ${scopeKind === 'global_vault' ? 'selected' : ''}`}
              style={{ width: '100%', textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
              onClick={() => {
                setScopeKind('global_vault');
                setTargetId('');
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="truncate" style={{ fontWeight: 600 }}>Skill Vault</div>
                <div className="stat-label mono truncate">{overview.config.vaultRoot}</div>
              </div>
              <span className="badge tabular">{overview.vaultSkillsCount} skills</span>
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <HardDrive size={14} /> Workspaces ({realWorkspaces.length})
            </span>
          </div>
          <div className="list-stack" style={{ maxHeight: 220, overflowY: 'auto' }}>
            {realWorkspaces.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`list-row ${
                  scopeKind === 'workspace' && targetId === p.id ? 'selected' : ''
                }`}
                style={{ width: '100%', textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
                onClick={() => {
                  setScopeKind('workspace');
                  setTargetId(p.id);
                  setSelectedFolderPath('');
                }}
                title={p.workspacePaths.join('\n')}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span className="truncate" style={{ fontWeight: 600 }}>{p.name}</span>
                    {p.workspacePaths.length > 1 && (
                      <span
                        className="badge info tabular"
                        style={{ fontSize: 9, padding: '0 4px', lineHeight: '14px', flexShrink: 0 }}
                        title={p.workspacePaths.join('\n')}
                      >
                        +{p.workspacePaths.length - 1}
                      </span>
                    )}
                  </div>
                  <div className="stat-label mono truncate">{p.workspacePaths[0]}</div>
                </div>
                <span className="badge tabular">{p.conversationCount}</span>
              </button>
            ))}
            {realWorkspaces.length === 0 && (
              <div className="stat-label">No registered workspace folders found.</div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <MessageSquare size={14} /> Conversations ({conversations.length})
            </span>
          </div>
          <input
            className="input"
            placeholder="Filter conversations..."
            value={convSearch}
            onChange={(e) => setConvSearch(e.target.value)}
          />
          <div className="list-stack" style={{ maxHeight: 280, overflowY: 'auto' }}>
            {filteredConversations.map((c) => (
              <button
                key={`${c.source}:${c.id}`}
                type="button"
                className={`list-row ${
                  scopeKind === 'conversation' && targetId === c.id ? 'selected' : ''
                }`}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  cursor: 'pointer',
                  color: 'inherit',
                  ...(c.parentConversationId ? { paddingLeft: 16, borderLeft: '2px solid var(--fg-info)' } : {}),
                }}
                onClick={() => {
                  setScopeKind('conversation');
                  setTargetId(c.id);
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="truncate" style={{ fontWeight: 600 }}>{c.title}</div>
                  <div className="stat-label mono truncate">
                    {c.projectName} &middot; {c.id.slice(0, 8)}
                  </div>
                </div>
                <span className="badge warning tabular">{formatBytes(c.totalBytes)}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Right Column: Interactive Folder Tree */}
      <div className="list-stack" style={{ gap: 10 }}>
        <div className="card">
          <div className="card-header">
            <div style={{ minWidth: 0, flex: '1 1 240px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <FolderTree size={15} />
                <span>{treeResult?.title || 'Folder Tree'}</span>
              </div>
              <div className="stat-label mono truncate">
                {treeResult?.subtitle || ''}
              </div>
            </div>
            {treeResult && (
              <div className="toolbar">
                {treeResult.roots.length > 1 && (
                  <span className="badge success tabular">{treeResult.roots.length} roots</span>
                )}
                <span className="badge info tabular">{treeResult.totalItems} files</span>
                <span className="badge warning tabular">{formatBytes(treeResult.totalBytes)}</span>
              </div>
            )}
          </div>

          {selectedWorkspaceProject && selectedWorkspaceProject.workspacePaths.length > 1 && (
            <div className="toolbar" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
              <button
                type="button"
                className={`btn sm ${selectedFolderPath === '' ? 'primary' : ''}`}
                onClick={() => setSelectedFolderPath('')}
              >
                All Folders ({selectedWorkspaceProject.workspacePaths.length})
              </button>
              {selectedWorkspaceProject.workspacePaths.map((wp, idx) => {
                const segs = wp.replace(/[\\/]+$/, '').split(/[\\/]/);
                const shortName = segs[segs.length - 1] || wp;
                const active = selectedFolderPath.toLowerCase() === wp.toLowerCase();
                return (
                  <button
                    key={wp}
                    type="button"
                    className={`btn sm ${active ? 'primary' : ''}`}
                    title={wp}
                    onClick={() => setSelectedFolderPath(wp)}
                  >
                    <Folder size={11} /> {shortName}
                    {idx === 0 ? ' (Primary)' : ''}
                  </button>
                );
              })}
            </div>
          )}

          <div className="toolbar">
            <select
              className="select"
              value={maxDepth}
              aria-label="Tree scan depth"
              onChange={(e) => setMaxDepth(Number(e.target.value))}
            >
              <option value={2}>Depth: 2</option>
              <option value={4}>Depth: 4</option>
              <option value={6}>Depth: 6</option>
            </select>
            <input
              className="input"
              style={{ flex: 1, minWidth: 160 }}
              placeholder="Filter tree by folder, file, or Antigravity role..."
              value={treeFilter}
              onChange={(e) => setTreeFilter(e.target.value)}
            />
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={hideHeavy}
                onChange={(e) => setHideHeavy(e.target.checked)}
              />
              Hide node_modules/.git
            </label>
            <button
              type="button"
              className="btn sm"
              disabled={!treeResult}
              onClick={() => treeResult && setExpandedPaths(collectAllDirPaths(treeResult.roots))}
            >
              Expand All
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={!treeResult}
              onClick={() => treeResult && setExpandedPaths(collectDefaultExpanded(treeResult.roots, 0))}
            >
              Collapse
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={!treeResult}
              onClick={() => treeResult && void copyText(renderAsciiFromRoots(treeResult.roots), 'ASCII tree')}
            >
              <Copy size={12} /> Copy ASCII Tree
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || loading}
              onClick={() => void loadTree(scopeKind, targetId, maxDepth, hideHeavy, selectedFolderPath)}
            >
              <RefreshCw size={12} /> {loading ? 'Scanning...' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="card" style={{ padding: 8 }}>
          {loading && !treeResult && (
            <div className="stat-label" style={{ padding: 12 }}>Scanning folder structure...</div>
          )}
          {treeResult && treeResult.roots.length === 0 && (
            <div className="stat-label" style={{ padding: 12 }}>
              No files or folders found on disk for this selection.
            </div>
          )}
          {treeResult && treeResult.roots.length > 0 && (
            <div className="list-stack" style={{ gap: 2 }}>
              {treeResult.roots.map((root) => renderNode(root, 0))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
