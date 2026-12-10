import React, { useEffect, useState } from 'react';
import {
  Database,
  FolderPlus,
  HardDrive,
  Plus,
  RotateCcw,
  Save,
  Settings,
  Trash2,
  Wifi,
} from 'lucide-react';
import type {
  ArchiveMode,
  CustomDirectoryEntry,
  CustomDirectoryRole,
  StorageOverview,
} from '../../shared/types';
import { formatBytes, GITHUB_URL } from '../utils';
import { SCROLLER_FONTS, type ScrollerFontId } from '../assets/scrollerBitmapFont';
import type { XmRepeatMode } from '../audio/xmParser';

interface ConfigTabProps {
  overview: StorageOverview;
  busy: boolean;
  canSendMessage: boolean;
  viewMode?: 'amiga' | 'original';
  crtFx?: boolean;
  scrollerFont?: ScrollerFontId;
  musicState?: 'playing' | 'blocked' | 'paused';
  musicVolume?: number;
  repeatMode?: XmRepeatMode;
  trackName?: string;
  trackIndex?: number;
  trackCount?: number;
  musicOrder?: number;
  musicTotalOrders?: number;
  onChangeViewMode?: (mode: 'amiga' | 'original') => void;
  onToggleCrtFx?: () => void;
  onChangeScrollerFont?: (font: ScrollerFontId) => void;
  onToggleMusic?: () => void;
  onSeekOrder?: (delta: number) => void;
  onCycleRepeat?: () => void;
  onCycleTrack?: () => void;
  onChangeMusicVolume?: (vol: number) => void;
  onOpenLink?: (url: string) => void;
  onSaveConfig: (patch: {
    geminiRoot?: string;
    vaultRoot?: string;
    projectsRoot?: string;
    backupRoot?: string;
    defaultArchiveMode?: ArchiveMode;
    writeArchivedMarkers?: boolean;
    workspaceBookmarks?: string[];
    customDirectories?: CustomDirectoryEntry[];
    tokenRulesBudget?: number;
    tokenCustomizationsBudget?: number;
  }) => Promise<void>;
  onResetPreset: (preset: 'generic' | 'autodetect') => Promise<void>;
  onEnsureDir: (dirPath: string) => Promise<void>;
  onSetLsSession: (lsAddress: string, lsCsrfToken: string) => Promise<void>;
}

const ROLE_LABELS: Record<CustomDirectoryRole, string> = {
  storage: 'Storage',
  workspace: 'Workspace',
  backups: 'Backups',
  archive: 'Archive',
  custom: 'Custom',
};

export const ConfigTab: React.FC<ConfigTabProps> = ({
  overview,
  busy,
  canSendMessage,
  viewMode = 'amiga',
  crtFx = true,
  scrollerFont = 'blue-dither',
  musicState = 'paused',
  musicVolume = 0.65,
  repeatMode = 'song',
  trackName = 'DROP_PANIC.MOD',
  trackIndex = 0,
  trackCount = 2,
  musicOrder = 0,
  musicTotalOrders = 64,
  onChangeViewMode,
  onToggleCrtFx,
  onChangeScrollerFont,
  onToggleMusic,
  onSeekOrder,
  onCycleRepeat,
  onCycleTrack,
  onChangeMusicVolume,
  onOpenLink,
  onSaveConfig,
  onResetPreset,
  onEnsureDir,
  onSetLsSession,
}) => {
  const cfg = overview.config;

  const [vaultRootInput, setVaultRootInput] = useState(cfg.vaultRoot);
  const [projectsRootInput, setProjectsRootInput] = useState(cfg.projectsRoot);
  const [backupRootInput, setBackupRootInput] = useState(cfg.backupRoot);
  const [geminiRootInput, setGeminiRootInput] = useState(cfg.geminiRoot ?? '');
  const [archiveMode, setArchiveMode] = useState<ArchiveMode>(cfg.defaultArchiveMode);
  const [writeMarkers, setWriteMarkers] = useState<boolean>(cfg.writeArchivedMarkers);
  const [rulesBudgetInput, setRulesBudgetInput] = useState<string>(
    String(cfg.tokenRulesBudget ?? 20000),
  );
  const [otherBudgetInput, setOtherBudgetInput] = useState<string>(
    String(cfg.tokenCustomizationsBudget ?? 20000),
  );
  const [bookmarkInput, setBookmarkInput] = useState('');

  const [newDirLabel, setNewDirLabel] = useState('');
  const [newDirPath, setNewDirPath] = useState('');
  const [newDirRole, setNewDirRole] = useState<CustomDirectoryRole>('custom');
  const [newDirScan, setNewDirScan] = useState(true);

  const [lsAddress, setLsAddress] = useState('');
  const [lsToken, setLsToken] = useState('');

  useEffect(() => {
    setVaultRootInput(cfg.vaultRoot);
    setProjectsRootInput(cfg.projectsRoot);
    setBackupRootInput(cfg.backupRoot);
    setGeminiRootInput(cfg.geminiRoot ?? '');
    setArchiveMode(cfg.defaultArchiveMode);
    setWriteMarkers(cfg.writeArchivedMarkers);
    setRulesBudgetInput(String(cfg.tokenRulesBudget ?? 20000));
    setOtherBudgetInput(String(cfg.tokenCustomizationsBudget ?? 20000));
  }, [cfg]);

  const customStatuses = overview.customDirectoryStatuses ?? [];
  const dirExistsMap = new Map(overview.directories.map((d) => [d.path.toLowerCase(), d]));

  const renderDirActions = (pathValue: string) => {
    const trimmed = pathValue.trim();
    if (!trimmed) return null;
    const known = dirExistsMap.get(trimmed.toLowerCase());
    const missing = known ? !known.exists : false;
    return (
      <button
        className="btn sm"
        disabled={busy || !trimmed}
        title="Ensure folder exists on disk"
        onClick={() => void onEnsureDir(trimmed)}
      >
        <FolderPlus size={12} /> {missing ? 'Create Folder' : 'Ensure Exists'}
      </button>
    );
  };

  const handleAddCustomDir = async () => {
    const trimmedPath = newDirPath.trim();
    if (!trimmedPath) return;
    const entry: CustomDirectoryEntry = {
      id: `custom-${Date.now()}`,
      label: newDirLabel.trim() || trimmedPath.split(/[/\\]/).filter(Boolean).pop() || trimmedPath,
      path: trimmedPath,
      role: newDirRole,
      scanOnDashboard: newDirScan,
    };
    const next = [...cfg.customDirectories, entry];
    await onSaveConfig({ customDirectories: next });
    setNewDirLabel('');
    setNewDirPath('');
    setNewDirRole('custom');
    setNewDirScan(true);
  };

  return (
    <div className="list-stack" style={{ gap: 12 }}>
      {onChangeViewMode && (
        <div className="card">
          <div className="card-header">
            <span>Display &amp; Interface Theme</span>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="mono"
              style={{ color: 'var(--fg-info)', fontSize: 11 }}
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
          <div className="toolbar">
            <button
              className={`btn sm ${viewMode === 'amiga' ? 'primary' : ''}`}
              onClick={() => onChangeViewMode('amiga')}
            >
              Commodore Amiga Edition
            </button>
            <button
              className={`btn sm ${viewMode === 'original' ? 'primary' : ''}`}
              onClick={() => onChangeViewMode('original')}
            >
              Original View
            </button>
            {viewMode === 'amiga' && onToggleCrtFx && (
              <button className="btn sm" onClick={onToggleCrtFx}>
                CRT Scanlines: {crtFx ? 'ON' : 'OFF'}
              </button>
            )}
            {viewMode === 'amiga' && onChangeScrollerFont && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                Scroller Font
                <select
                  aria-label="Config Scroller Font"
                  value={scrollerFont}
                  onChange={(e) => onChangeScrollerFont(e.target.value as ScrollerFontId)}
                  style={{ width: 'auto', minWidth: 165 }}
                >
                  {SCROLLER_FONTS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {onToggleMusic && (
              <button className={`btn sm ${musicState === 'playing' ? 'primary' : ''}`} onClick={onToggleMusic}>
                {trackName} ({String(musicOrder + 1).padStart(2, '0')}/{String(musicTotalOrders).padStart(2, '0')}):{' '}
                {musicState === 'playing' ? 'ON' : musicState === 'blocked' ? 'PLAY' : 'OFF'}
              </button>
            )}
            {onCycleTrack && trackCount > 1 && (
              <button className="btn sm" onClick={onCycleTrack} title="Switch tracker module">
                Tape {trackIndex + 1}/{trackCount} &raquo;
              </button>
            )}
            {onSeekOrder && (
              <>
                <button className="btn sm" onClick={() => onSeekOrder(-1)}>
                  &laquo; Rew
                </button>
                <button className="btn sm" onClick={() => onSeekOrder(1)}>
                  FF &raquo;
                </button>
              </>
            )}
            {onCycleRepeat && (
              <button className="btn sm" onClick={onCycleRepeat}>
                Repeat: {repeatMode.toUpperCase()}
              </button>
            )}
            {onChangeMusicVolume && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                Vol
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(musicVolume * 100)}
                  onChange={(e) => onChangeMusicVolume(Number(e.target.value) / 100)}
                  style={{ width: 78 }}
                />
              </label>
            )}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Settings size={15} /> Standard Directories &amp; Generic Presets
          </span>
          <div className="toolbar">
            <button
              className="btn sm"
              disabled={busy}
              title={
                overview.autoDetectedDefaults
                  ? `Vault: ${overview.autoDetectedDefaults.vaultRoot}\nProjects: ${overview.autoDetectedDefaults.projectsRoot}\nBackups: ${overview.autoDetectedDefaults.backupRoot}`
                  : undefined
              }
              onClick={() => void onResetPreset('autodetect')}
            >
              <HardDrive size={12} /> Auto-Detect Drive Paths
            </button>
            <button
              className="btn sm"
              disabled={busy}
              title={
                overview.genericDefaults
                  ? `Vault: ${overview.genericDefaults.vaultRoot}\nProjects: ${overview.genericDefaults.projectsRoot}\nBackups: ${overview.genericDefaults.backupRoot}`
                  : undefined
              }
              onClick={() => void onResetPreset('generic')}
            >
              <RotateCcw size={12} /> Generic Portable Defaults
            </button>
          </div>
        </div>

        <div className="list-stack" style={{ gap: 10 }}>
          <div>
            <label className="stat-label">
              Skill Vault Root (skills, scripts &amp; archived artifacts)
            </label>
            <div className="toolbar">
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 220 }}
                value={vaultRootInput}
                onChange={(e) => setVaultRootInput(e.target.value)}
                placeholder={overview.genericDefaults?.vaultRoot || 'D:\\AntigravityVault'}
              />
              {renderDirActions(vaultRootInput)}
            </div>
          </div>

          <div>
            <label className="stat-label">
              Projects Root (default folder for New Projects, Unregistered Scan &amp; Migrations)
            </label>
            <div className="toolbar">
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 220 }}
                value={projectsRootInput}
                onChange={(e) => setProjectsRootInput(e.target.value)}
                placeholder={overview.genericDefaults?.projectsRoot || 'D:\\AntigravityVault\\Projects'}
              />
              {renderDirActions(projectsRootInput)}
            </div>
          </div>

          <div>
            <label className="stat-label">
              Backups Root (default destination for compressed .zip / .tar.gz archives)
            </label>
            <div className="toolbar">
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 220 }}
                value={backupRootInput}
                onChange={(e) => setBackupRootInput(e.target.value)}
                placeholder={overview.genericDefaults?.backupRoot || 'D:\\AntigravityVault\\backups'}
              />
              {renderDirActions(backupRootInput)}
            </div>
          </div>

          <div>
            <label className="stat-label">
              Gemini Root Override (leave blank for generic auto: <span className="mono">{overview.genericDefaults?.geminiRoot || '~/.gemini'}</span>)
            </label>
            <div className="toolbar">
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 220 }}
                value={geminiRootInput}
                onChange={(e) => setGeminiRootInput(e.target.value)}
                placeholder={`Auto (${overview.geminiRoot})`}
              />
              {geminiRootInput.trim() && (
                <button className="btn sm" disabled={busy} onClick={() => setGeminiRootInput('')}>
                  Use Auto
                </button>
              )}
            </div>
            <div className="stat-label">
              Active resolved root: <span className="mono">{overview.geminiRoot}</span>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
            <div>
              <label className="stat-label">Rules Token Budget (Antigravity default: 20,000)</label>
              <input
                className="input mono"
                type="number"
                min={1000}
                step={1000}
                value={rulesBudgetInput}
                onChange={(e) => setRulesBudgetInput(e.target.value)}
              />
            </div>
            <div>
              <label className="stat-label">Other Customizations Budget (Skills+Subagents+MCP)</label>
              <input
                className="input mono"
                type="number"
                min={1000}
                step={1000}
                value={otherBudgetInput}
                onChange={(e) => setOtherBudgetInput(e.target.value)}
              />
            </div>
          </div>

          <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
            <button
              className="btn primary"
              disabled={busy || !vaultRootInput.trim() || !projectsRootInput.trim() || !backupRootInput.trim()}
              onClick={() =>
                void onSaveConfig({
                  vaultRoot: vaultRootInput.trim(),
                  projectsRoot: projectsRootInput.trim(),
                  backupRoot: backupRootInput.trim(),
                  geminiRoot: geminiRootInput.trim(),
                  tokenRulesBudget: Math.max(1000, Number(rulesBudgetInput) || 20000),
                  tokenCustomizationsBudget: Math.max(1000, Number(otherBudgetInput) || 20000),
                })
              }
            >
              <Save size={12} /> Save Standard Directories
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <span>Custom &amp; Generic Directories ({customStatuses.length})</span>
          <span className="stat-label">
            Tracked in Dashboard Breakdown or Vault Workspace Pickers
          </span>
        </div>

        <div className="toolbar" style={{ alignItems: 'flex-end' }}>
          <div style={{ minWidth: 140 }}>
            <label className="stat-label">Label</label>
            <input
              className="input"
              placeholder="e.g. ISOs / Shared Scripts"
              value={newDirLabel}
              onChange={(e) => setNewDirLabel(e.target.value)}
            />
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <label className="stat-label">Directory Path</label>
            <input
              className="input mono"
              placeholder="D:\CustomFolder or G:\My Drive\Workspaces"
              value={newDirPath}
              onChange={(e) => setNewDirPath(e.target.value)}
            />
          </div>
          <div>
            <label className="stat-label">Role</label>
            <select
              className="select"
              value={newDirRole}
              onChange={(e) => setNewDirRole(e.target.value as CustomDirectoryRole)}
            >
              <option value="custom">Custom</option>
              <option value="storage">Storage</option>
              <option value="workspace">Workspace</option>
              <option value="backups">Backups</option>
              <option value="archive">Archive</option>
            </select>
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, paddingBottom: 6 }}>
            <input
              type="checkbox"
              checked={newDirScan}
              onChange={(e) => setNewDirScan(e.target.checked)}
            />
            Dashboard Scan
          </label>
          <button
            className="btn primary"
            disabled={busy || !newDirPath.trim()}
            onClick={() => void handleAddCustomDir()}
          >
            <Plus size={12} /> Add Directory
          </button>
        </div>

        <div className="list-stack">
          {customStatuses.map((dir) => (
            <div key={dir.id} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>{dir.label}</strong>
                  <span className="badge info">{ROLE_LABELS[dir.role] || dir.role}</span>
                  {dir.exists ? (
                    <span className="badge success tabular">
                      {formatBytes(dir.bytes)} ({dir.fileCount} files)
                    </span>
                  ) : (
                    <span className="badge warning">Not Created</span>
                  )}
                  <span className="badge">
                    {dir.scanOnDashboard ? 'In Dashboard' : 'Dashboard Hidden'}
                  </span>
                </div>
                <div className="stat-label mono truncate">{dir.path}</div>
              </div>
              <div className="toolbar">
                {!dir.exists && (
                  <button
                    className="btn sm"
                    disabled={busy}
                    onClick={() => void onEnsureDir(dir.path)}
                  >
                    <FolderPlus size={12} /> Create Folder
                  </button>
                )}
                <button
                  className="btn sm"
                  disabled={busy}
                  onClick={() =>
                    void onSaveConfig({
                      customDirectories: cfg.customDirectories.map((item) =>
                        item.id === dir.id
                          ? { ...item, scanOnDashboard: !item.scanOnDashboard }
                          : item,
                      ),
                    })
                  }
                >
                  {dir.scanOnDashboard ? 'Hide on Dashboard' : 'Show on Dashboard'}
                </button>
                <button
                  className="btn sm danger"
                  disabled={busy}
                  onClick={() =>
                    void onSaveConfig({
                      customDirectories: cfg.customDirectories.filter((item) => item.id !== dir.id),
                    })
                  }
                >
                  <Trash2 size={12} /> Remove
                </button>
              </div>
            </div>
          ))}
          {customStatuses.length === 0 && (
            <div className="stat-label">
              No custom directories configured yet. Add any folder above to track its size on the Dashboard or pick it as a Workspace skill target.
            </div>
          )}
        </div>
      </div>

      <div className="split-2 split-equal">
        <div className="card">
          <div className="card-header">
            <span>Workspace Bookmarks ({cfg.workspaceBookmarks.length})</span>
          </div>
          <div className="toolbar">
            <input
              className="input mono"
              style={{ flex: 1 }}
              placeholder="C:\path\to\workspace"
              value={bookmarkInput}
              onChange={(e) => setBookmarkInput(e.target.value)}
            />
            <button
              className="btn sm primary"
              disabled={busy || !bookmarkInput.trim()}
              onClick={async () => {
                const next = [...cfg.workspaceBookmarks, bookmarkInput.trim()];
                await onSaveConfig({ workspaceBookmarks: next });
                setBookmarkInput('');
              }}
            >
              <Plus size={12} /> Add
            </button>
          </div>
          <div className="list-stack">
            {cfg.workspaceBookmarks.map((bm) => (
              <div key={bm} className="list-row">
                <span className="mono truncate" style={{ flex: 1 }}>
                  {bm}
                </span>
                <button
                  className="btn sm danger"
                  disabled={busy}
                  onClick={() =>
                    void onSaveConfig({
                      workspaceBookmarks: cfg.workspaceBookmarks.filter((b) => b !== bm),
                    })
                  }
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            {cfg.workspaceBookmarks.length === 0 && (
              <div className="stat-label">
                Bookmarked paths appear in Skill Vault &rarr; Workspace Skills dropdowns alongside discovered projects.
              </div>
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <span>Artifact Archive Defaults</span>
          </div>
          <div className="list-stack" style={{ gap: 10 }}>
            <div>
              <label className="stat-label">Default Archive Mode</label>
              <select
                className="select"
                style={{ width: '100%' }}
                value={archiveMode}
                onChange={(e) => setArchiveMode(e.target.value as ArchiveMode)}
              >
                <option value="move_index">Move to Vault + Index Record (Recommended)</option>
                <option value="copy_only">Copy / Export Only (Keep Original)</option>
                <option value="move_symlink">Move to Vault + Create Symlink Back</option>
              </select>
            </div>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={writeMarkers}
                onChange={(e) => setWriteMarkers(e.target.checked)}
              />
              Write <span className="mono">.vault-archived.json</span> pointer files in source folders
            </label>
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn sm primary"
                disabled={busy}
                onClick={() =>
                  void onSaveConfig({
                    defaultArchiveMode: archiveMode,
                    writeArchivedMarkers: writeMarkers,
                  })
                }
              >
                <Save size={12} /> Save Archive Defaults
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {overview.lsConnected ? <Wifi size={15} /> : <Database size={15} />} Connection Mode &amp; Optional Session LS Override
          </span>
          <span className={`badge ${overview.lsConnected ? 'success' : 'info'}`}>
            {overview.lsConnected ? 'Live LS Connected' : 'Local SQLite & Filesystem Mode'}
          </span>
        </div>
        <div className="stat-label">
          Antigravity spawns MCP plugin servers isolated from session tokens, so{' '}
          <strong>Local SQLite &amp; Filesystem Mode</strong>
          {canSendMessage ? ' (paired with Side Panel Chat Agent live delete)' : ''} is normal. If you ever run an explicit session Language Server endpoint, you can attach it in memory for this session (never persisted to disk).
        </div>
        <div className="toolbar">
          <input
            className="input mono"
            style={{ flex: 1, minWidth: 160 }}
            placeholder="LS Address (e.g. 127.0.0.1:5387)"
            value={lsAddress}
            onChange={(e) => setLsAddress(e.target.value)}
          />
          <input
            className="input mono"
            type="password"
            style={{ flex: 1, minWidth: 160 }}
            placeholder="CSRF Token (memory-only)"
            value={lsToken}
            onChange={(e) => setLsToken(e.target.value)}
          />
          <button
            className="btn sm primary"
            disabled={busy || !lsAddress.trim() || !lsToken.trim()}
            onClick={() => void onSetLsSession(lsAddress.trim(), lsToken.trim())}
          >
            Apply Session Override
          </button>
          {overview.lsConnected && (
            <button
              className="btn sm"
              disabled={busy}
              onClick={async () => {
                setLsAddress('');
                setLsToken('');
                await onSetLsSession('', '');
              }}
            >
              Clear Override
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
