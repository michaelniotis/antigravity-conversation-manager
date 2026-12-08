import React, { useState } from 'react';
import {
  ArrowDownToLine,
  FileText,
  FolderPlus,
  HardDrive,
  Link2,
  Lock,
  Plus,
  Settings,
  Unlink,
} from 'lucide-react';
import type {
  InstalledSkillEntry,
  ProjectSummary,
  VaultSkillsOverview,
} from '../../shared/types';
import { formatBytes } from '../utils';

interface VaultTabProps {
  vaultOverview: VaultSkillsOverview;
  projects: ProjectSummary[];
  busy: boolean;
  onOpenConfig: () => void;
  onSelectWorkspace: (workspacePath: string) => Promise<void>;
  onLinkSkill: (skillName: string, scope: 'global' | 'workspace', workspacePath?: string) => Promise<void>;
  onUnlinkSkill: (skillName: string, scope: 'global' | 'workspace', workspacePath?: string) => Promise<void>;
  onAdoptLocalSkill: (skillName: string) => Promise<void>;
  onCreateSkill: (skillName: string, description: string) => Promise<void>;
  onOpenSkillFile: (filePath: string) => Promise<void>;
}

export const VaultTab: React.FC<VaultTabProps> = ({
  vaultOverview,
  projects,
  busy,
  onOpenConfig,
  onSelectWorkspace,
  onLinkSkill,
  onUnlinkSkill,
  onAdoptLocalSkill,
  onCreateSkill,
  onOpenSkillFile,
}) => {
  const [workspaceInput, setWorkspaceInput] = useState(vaultOverview.selectedWorkspace || '');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillDesc, setNewSkillDesc] = useState('');

  const knownWorkspaces = Array.from(
    new Set([
      ...vaultOverview.config.workspaceBookmarks,
      ...vaultOverview.config.customDirectories
        .filter((d) => d.role === 'workspace')
        .map((d) => d.path),
      ...projects.flatMap((p) => p.workspacePaths),
    ]),
  ).filter(Boolean);

  const renderInstalledList = (entries: InstalledSkillEntry[], scope: 'global' | 'workspace') => (
    <div className="list-stack">
      {entries.map((entry) => {
        const badgeClass =
          entry.kind === 'vault_junction'
            ? 'success'
            : entry.kind === 'skillshare_junction'
              ? 'info'
              : entry.kind === 'local_dir'
                ? 'warning'
                : 'danger';

        const kindLabel =
          entry.kind === 'vault_junction'
            ? 'Vault Junction'
            : entry.kind === 'skillshare_junction'
              ? 'Skillshare Protected'
              : entry.kind === 'external_junction'
                ? 'External Junction'
                : 'Local Unmanaged';

        return (
          <div key={`${scope}:${entry.name}`} className="list-row">
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <strong>{entry.name}</strong>
                <span className={`badge ${badgeClass}`}>
                  {entry.protected && <Lock size={10} />}
                  {kindLabel}
                </span>
                {!entry.hasSkillMd && <span className="badge danger">Missing SKILL.md</span>}
              </div>
              <div className="stat-label mono truncate">
                {entry.targetPath ? `→ ${entry.targetPath}` : entry.fullPath}
              </div>
              {entry.protectionReason && (
                <div className="stat-label">{entry.protectionReason}</div>
              )}
            </div>
            <div className="toolbar">
              {entry.hasSkillMd && (
                <button
                  className="btn sm"
                  onClick={() => onOpenSkillFile(`${entry.fullPath}\\SKILL.md`)}
                >
                  <FileText size={12} /> SKILL.md
                </button>
              )}
              {entry.kind === 'local_dir' && scope === 'global' && entry.hasSkillMd && (
                <button
                  className="btn sm primary"
                  disabled={busy}
                  onClick={() => onAdoptLocalSkill(entry.name)}
                >
                  <ArrowDownToLine size={12} /> Adopt to Vault
                </button>
              )}
              {entry.kind === 'vault_junction' && (
                <button
                  className="btn sm danger"
                  disabled={busy}
                  onClick={() =>
                    onUnlinkSkill(
                      entry.name,
                      scope,
                      scope === 'workspace' ? workspaceInput : undefined,
                    )
                  }
                >
                  <Unlink size={12} /> Unlink
                </button>
              )}
            </div>
          </div>
        );
      })}
      {entries.length === 0 && (
        <div className="stat-label">
          {scope === 'workspace' && !workspaceInput
            ? 'Select or enter a workspace path above to inspect <workspace>/.agents/skills/.'
            : 'No skills found in this scope.'}
        </div>
      )}
    </div>
  );

  return (
    <div className="list-stack" style={{ gap: 12 }}>
      <div className="card">
        <div className="card-header">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong>Skill Vault:</strong>
            <span className="mono">{vaultOverview.config.vaultRoot}</span>
            {vaultOverview.vaultDrive && (
              <span className="badge info tabular">
                <HardDrive size={11} /> {vaultOverview.vaultDrive.letter} ({formatBytes(vaultOverview.vaultDrive.freeBytes)} free)
              </span>
            )}
          </span>
          <button className="btn sm" onClick={onOpenConfig}>
            <Settings size={12} /> Configure
          </button>
        </div>
        <div className="stat-label">
          Subfolders: <span className="mono">{vaultOverview.config.vaultRoot}\skills</span>,{' '}
          <span className="mono">\scripts</span>, <span className="mono">\artifacts</span>
          {!vaultOverview.vaultExists && ' (created automatically on first write or in Config)'}
        </div>
      </div>

      <div className="split-2 split-equal">
        <div className="card">
          <div className="card-header">
            <span>Skill Vault Library ({vaultOverview.vaultSkills.length})</span>
            <button
              className="btn sm primary"
              disabled={busy}
              onClick={() => setShowCreateModal(true)}
            >
              <Plus size={12} /> New Skill
            </button>
          </div>
          <div className="list-stack">
            {vaultOverview.vaultSkills.map((skill) => (
              <div key={skill.name} className="list-row">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong>{skill.name}</strong>
                    {skill.hasSkillMd ? (
                      <span className="badge success">Valid SKILL.md</span>
                    ) : (
                      <span className="badge danger">Missing SKILL.md</span>
                    )}
                    {skill.linkedGlobal && <span className="badge info">Global</span>}
                    {skill.linkedWorkspaces.length > 0 && (
                      <span className="badge info">{skill.linkedWorkspaces.length} Workspace(s)</span>
                    )}
                  </div>
                  <div className="stat-label truncate">{skill.description}</div>
                  <div className="stat-label mono truncate">
                    {skill.vaultPath} &middot; {formatBytes(skill.bytes)}
                  </div>
                </div>
                <div className="toolbar">
                  {skill.hasSkillMd && (
                    <button
                      className="btn sm"
                      onClick={() => onOpenSkillFile(`${skill.vaultPath}\\SKILL.md`)}
                    >
                      <FileText size={12} /> Edit
                    </button>
                  )}
                  <button
                    className="btn sm primary"
                    disabled={busy || !skill.hasSkillMd || skill.linkedGlobal}
                    onClick={() => onLinkSkill(skill.name, 'global')}
                  >
                    <Link2 size={12} /> {skill.linkedGlobal ? 'Linked Global' : 'Link Global'}
                  </button>
                  <button
                    className="btn sm"
                    disabled={busy || !skill.hasSkillMd || !workspaceInput.trim()}
                    onClick={() => onLinkSkill(skill.name, 'workspace', workspaceInput.trim())}
                  >
                    <FolderPlus size={12} /> Link Workspace
                  </button>
                </div>
              </div>
            ))}
            {vaultOverview.vaultSkills.length === 0 && (
              <div className="stat-label">
                No skills in Skill Vault yet. Adopt a local skill from ~/.gemini/config/skills/ or click "New Skill".
              </div>
            )}
          </div>
        </div>

        <div className="list-stack" style={{ gap: 12 }}>
          <div className="card">
            <div className="card-header">
              <span>Global Skills (~/.gemini/config/skills/)</span>
              <span className="badge">{vaultOverview.globalSkills.length}</span>
            </div>
            {renderInstalledList(vaultOverview.globalSkills, 'global')}
          </div>

          <div className="card">
            <div className="card-header">
              <span>Workspace Skills (&lt;workspace&gt;/.agents/skills/)</span>
            </div>
            <div className="toolbar">
              {knownWorkspaces.length > 0 && (
                <select
                  className="select"
                  style={{ maxWidth: 240 }}
                  value={workspaceInput}
                  onChange={(e) => {
                    setWorkspaceInput(e.target.value);
                    if (e.target.value) void onSelectWorkspace(e.target.value);
                  }}
                >
                  <option value="">Pick project workspace...</option>
                  {knownWorkspaces.map((ws) => (
                    <option key={ws} value={ws}>
                      {ws}
                    </option>
                  ))}
                </select>
              )}
              <input
                className="input mono"
                style={{ flex: 1, minWidth: 160 }}
                placeholder="C:\path\to\workspace"
                value={workspaceInput}
                onChange={(e) => setWorkspaceInput(e.target.value)}
              />
              <button
                className="btn sm"
                disabled={busy || !workspaceInput.trim()}
                onClick={() => onSelectWorkspace(workspaceInput.trim())}
              >
                Load
              </button>
            </div>
            {renderInstalledList(vaultOverview.workspaceSkills, 'workspace')}
          </div>
        </div>
      </div>

      {showCreateModal && (
        <div className="modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-header">
              <span>Create Skill Scaffold in Skill Vault</span>
              <button className="btn sm" onClick={() => setShowCreateModal(false)}>
                Cancel
              </button>
            </div>
            <label className="stat-label">Skill Name (kebab-case)</label>
            <input
              className="input mono"
              placeholder="my-custom-skill"
              value={newSkillName}
              onChange={(e) => setNewSkillName(e.target.value)}
            />
            <label className="stat-label">Description (for SKILL.md frontmatter)</label>
            <input
              className="input"
              placeholder="Concise description of when to activate this skill..."
              value={newSkillDesc}
              onChange={(e) => setNewSkillDesc(e.target.value)}
            />
            <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                disabled={busy || !newSkillName.trim()}
                onClick={async () => {
                  await onCreateSkill(newSkillName.trim(), newSkillDesc.trim());
                  setNewSkillName('');
                  setNewSkillDesc('');
                  setShowCreateModal(false);
                }}
              >
                Create in Skill Vault
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
