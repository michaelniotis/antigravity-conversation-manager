import React from 'react';
import {
  Archive,
  Coins,
  Database,
  FolderGit2,
  Gauge,
  HardDrive,
  Link2,
  Settings,
  Wifi,
  ArrowRight,
  Sparkles,
} from 'lucide-react';
import {
  APP_VERSION,
  type ConversationEntry,
  type StorageOverview,
  type TabId,
  type TokenMetricsOverview,
} from '../../shared/types';
import { formatBytes, formatTimeAgo, GITHUB_URL } from '../utils';

interface DashboardTabProps {
  overview: StorageOverview;
  tokenOverview?: TokenMetricsOverview;
  canSendMessage?: boolean;
  viewMode?: 'amiga' | 'original';
  onOpenLink?: (url: string) => void;
  onNavigate: (tab: TabId, opts?: { projectId?: string; conversationId?: string }) => void;
  onOpenCleanGarbage?: () => void;
}

export const DashboardTab: React.FC<DashboardTabProps> = ({
  overview,
  tokenOverview,
  canSendMessage,
  viewMode = 'original',
  onOpenLink,
  onNavigate,
  onOpenCleanGarbage,
}) => {
  const maxDirBytes = Math.max(
    1,
    ...overview.directories.filter((d) => d.key !== 'vault' && !d.key.startsWith('custom:')).map((d) => d.bytes),
  );

  return (
    <div className="list-stack" style={{ gap: 12 }}>
      {viewMode === 'amiga' && (
        <div
          className="amiga-display"
          style={{
            textAlign: 'center',
            padding: '4px 8px 6px',
            borderBottom: '1px solid var(--border-2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 13, color: '#d9ebff' }}>
            Conversation Manager {APP_VERSION}
          </div>
          <div style={{ fontSize: 11, color: '#8db6f8' }}>
            Commodore Amiga Edition &bull; Antigravity Vault, SQLite &amp; Proto Organizer
          </div>
          <div>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: 11, color: '#fde68a', textDecoration: 'underline' }}
              onClick={(e) => {
                if (onOpenLink) {
                  e.preventDefault();
                  onOpenLink(GITHUB_URL);
                }
              }}
            >
              {GITHUB_URL}
            </a>
          </div>
        </div>
      )}

      <div className={`banner ${overview.lsConnected ? 'success' : 'info'}`}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {overview.lsConnected ? <Wifi size={15} /> : <Database size={15} />}
          <span>{overview.lsStatusMessage}</span>
          {!overview.lsConnected && canSendMessage && (
            <span className="badge success">Side Panel Chat Bridge Ready</span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="mono">{overview.geminiRoot}</span>
          {onOpenCleanGarbage && (
            <button className="btn sm" onClick={onOpenCleanGarbage}>
              <Sparkles size={12} /> Clean Garbage
              {overview.garbageReport
                ? ` (${
                    overview.garbageReport.ghostIds.length +
                    overview.garbageReport.deadLocks.length +
                    overview.garbageReport.staleBackups.length +
                    overview.garbageReport.orphanIds.length
                  })`
                : ''}
            </button>
          )}
          <button className="btn sm" onClick={() => onNavigate('config')}>
            <Settings size={12} /> Configure
          </button>
        </div>
      </div>

      <div className="grid-cards">
        <div className="card">
          <div className="card-header">
            <span>~/.gemini Tracked</span>
            <Database size={15} />
          </div>
          <div className="stat-value tabular">{formatBytes(overview.totalGeminiTrackedBytes)}</div>
          <div className="stat-label">
            {overview.conversationCount} conversations across {overview.projectCount} projects
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Skill Vault Skills</span>
            <Link2 size={15} />
          </div>
          <div className="stat-value tabular">{overview.vaultSkillsCount}</div>
          <div className="stat-label">
            {overview.activeJunctionCount} active NTFS junction(s) &middot;{' '}
            <span className="mono">{overview.config.vaultRoot}</span>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Archived Artifacts</span>
            <Archive size={15} />
          </div>
          <div className="stat-value tabular">{overview.archivedManifestCount}</div>
          <div className="stat-label">
            {formatBytes(overview.archivedManifestBytes)} archived to Skill Vault
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Compressed Backups</span>
            <Archive size={15} />
          </div>
          <div className="stat-value tabular">{overview.backupCount}</div>
          <div className="stat-label truncate">
            {formatBytes(overview.backupTotalBytes)} &middot;{' '}
            <span className="mono">{overview.config.backupRoot}</span>
          </div>
        </div>

        {tokenOverview && (
          <button
            type="button"
            className="card"
            style={{ textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
            onClick={() => onNavigate('tokens')}
          >
            <div className="card-header">
              <span>Token Telemetry</span>
              <Coins size={15} />
            </div>
            <div className="stat-value tabular">
              ${tokenOverview.totalEstimatedUsd.toFixed(2)} est.
            </div>
            <div className="stat-label tabular">
              {(tokenOverview.totalPromptTokens / 1_000_000).toFixed(1)}M prompt &middot;{' '}
              {((tokenOverview.totalOutputTokens + tokenOverview.totalThinkingTokens) / 1_000_000).toFixed(2)}M gen &middot;{' '}
              {tokenOverview.totalLlmCalls.toLocaleString()} turns
            </div>
          </button>
        )}

        {tokenOverview && (
          <button
            type="button"
            className="card"
            style={{ textAlign: 'left', cursor: 'pointer', color: 'inherit' }}
            onClick={() => onNavigate('tokens')}
          >
            <div className="card-header">
              <span>Customization Budget</span>
              <Gauge size={15} />
            </div>
            <div className="stat-value tabular">
              {Math.round(
                (tokenOverview.customizationBudget.otherTotalTokens /
                  Math.max(1, tokenOverview.customizationBudget.otherLimit)) *
                  100,
              )}
              % Custom
            </div>
            <div className="stat-label tabular">
              Rules: {tokenOverview.customizationBudget.rulesTokens.toLocaleString()}/
              {tokenOverview.customizationBudget.rulesLimit.toLocaleString()} &middot; Other:{' '}
              {tokenOverview.customizationBudget.otherTotalTokens.toLocaleString()}/
              {tokenOverview.customizationBudget.otherLimit.toLocaleString()}
            </div>
          </button>
        )}
      </div>

      <div className="split-2 split-equal">
        <div className="card">
          <div className="card-header">
            <span>Local Volumes</span>
            <HardDrive size={15} />
          </div>
          <div className="list-stack">
            {overview.drives.map((d) => {
              const used = Math.max(0, d.totalBytes - d.freeBytes);
              const pct = d.totalBytes > 0 ? Math.min(100, Math.round((used / d.totalBytes) * 100)) : 0;
              return (
                <div key={d.letter} className="list-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong>
                      {d.letter} ({d.label})
                    </strong>
                    <span className="tabular stat-label">
                      {formatBytes(d.freeBytes)} free / {formatBytes(d.totalBytes)}
                    </span>
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${pct}%`,
                        background: pct > 85 ? 'var(--fg-danger)' : 'var(--fg-info)',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Storage Breakdown</span>
            <FolderGit2 size={15} />
          </div>
          <div className="list-stack">
            {overview.directories.map((dir) => {
              const pct =
                dir.key === 'vault'
                  ? 100
                  : Math.min(100, Math.round((dir.bytes / maxDirBytes) * 100));
              return (
                <div key={dir.key} className="list-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span>{dir.label}</span>
                    <span className="tabular stat-label">
                      {formatBytes(dir.bytes)} ({dir.itemCount} files)
                    </span>
                  </div>
                  {dir.key.startsWith('custom:') && (
                    <div className="stat-label mono truncate">{dir.path}</div>
                  )}
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${dir.exists ? Math.max(2, pct) : 0}%`,
                        background:
                          dir.key === 'vault' || dir.key.startsWith('custom:')
                            ? 'var(--fg-success)'
                            : 'var(--fg-info)',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <span>Top 10 Heaviest Conversations</span>
          <div className="toolbar">
            <button className="btn sm" onClick={() => onNavigate('projects')}>
              All Projects <ArrowRight size={12} />
            </button>
            <button className="btn sm primary" onClick={() => onNavigate('artifacts')}>
              Clean Heavy Artifacts <ArrowRight size={12} />
            </button>
          </div>
        </div>
        <div className="list-stack">
          {overview.heaviestConversations.map((c: ConversationEntry) => (
            <div key={`${c.source}:${c.id}`} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong className="truncate" style={{ maxWidth: 340 }}>
                    {c.title}
                  </strong>
                  <span className="badge info">{c.projectName}</span>
                  <span className="badge">{c.source}</span>
                </div>
                <div className="stat-label mono truncate">
                  {c.id} &middot; updated {formatTimeAgo(c.updatedAt)} &middot; {c.artifactCount} visible artifacts
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="badge warning tabular">{formatBytes(c.totalBytes)}</span>
                <button
                  className="btn sm"
                  onClick={() => onNavigate('projects', { projectId: c.projectId, conversationId: c.id })}
                >
                  Inspect
                </button>
                <button
                  className="btn sm primary"
                  onClick={() => onNavigate('artifacts', { projectId: c.projectId, conversationId: c.id })}
                >
                  Artifacts
                </button>
              </div>
            </div>
          ))}
          {overview.heaviestConversations.length === 0 && (
            <div className="stat-label">No conversations discovered in ~/.gemini.</div>
          )}
        </div>
      </div>
    </div>
  );
};
