import React, { useEffect, useState } from 'react';
import { AlertTriangle, Clock, FolderKanban, RefreshCw, Save, Wand2 } from 'lucide-react';
import type {
  ConversationEntry,
  ProjectSummary,
  ScheduledTaskEntry,
  UpdateScheduledTaskInput,
} from '../../shared/types';
import { formatTimeAgo } from '../utils';

interface ScheduledTabProps {
  tasks: ScheduledTaskEntry[];
  projects: ProjectSummary[];
  conversations: ConversationEntry[];
  busy: boolean;
  initialSidecarId?: string;
  onSaveTask: (input: UpdateScheduledTaskInput) => Promise<void>;
  onJumpToProject: (projectId: string) => void;
  onJumpToConversation: (projectId: string, conversationId: string) => void;
  onRefresh: () => Promise<void>;
}

const CRON_PRESETS: Array<{ label: string; expr: string }> = [
  { label: 'Hourly (0 * * * *)', expr: '0 * * * *' },
  { label: 'Every 6 hours (0 */6 * * *)', expr: '0 */6 * * *' },
  { label: 'Daily 09:00 (0 9 * * *)', expr: '0 9 * * *' },
  { label: 'Daily 17:00 (0 17 * * *)', expr: '0 17 * * *' },
  { label: 'Weekdays 09:00 (0 9 * * 1-5)', expr: '0 9 * * 1-5' },
  { label: 'Weekly Mon 09:00 (0 9 * * 1)', expr: '0 9 * * 1' },
];

export const ScheduledTab: React.FC<ScheduledTabProps> = ({
  tasks,
  projects,
  conversations,
  busy,
  initialSidecarId,
  onSaveTask,
  onJumpToProject,
  onJumpToConversation,
  onRefresh,
}) => {
  const [selectedId, setSelectedId] = useState<string>(
    () => initialSidecarId || tasks[0]?.sidecarId || '',
  );

  useEffect(() => {
    if (initialSidecarId && tasks.some((t) => t.sidecarId === initialSidecarId)) {
      setSelectedId(initialSidecarId);
    } else if (!tasks.some((t) => t.sidecarId === selectedId)) {
      setSelectedId(tasks[0]?.sidecarId || '');
    }
  }, [initialSidecarId, selectedId, tasks]);

  const active = tasks.find((t) => t.sidecarId === selectedId) ?? tasks[0] ?? null;

  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState<string>('');
  const [cronSchedule, setCronSchedule] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [reuseConversation, setReuseConversation] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [workspaceUrisText, setWorkspaceUrisText] = useState('');
  const [accessGrantsText, setAccessGrantsText] = useState('');

  useEffect(() => {
    if (!active) return;
    setDisplayName(active.displayName);
    setDescription(active.description);
    setProjectId(active.projectId ?? '');
    setCronSchedule(active.cronSchedule);
    setEnabled(active.enabled);
    setReuseConversation(active.reuseConversation);
    setPrompt(active.prompt);
    setWorkspaceUrisText(active.workspaceUris.join('\n'));
    setAccessGrantsText(active.accessGrants.join('\n'));
  }, [active]);

  const convMap = new Map(conversations.map((c) => [c.id.toLowerCase(), c]));
  const editableProjects = projects.filter((p) => !p.isVirtual || p.id === projectId);

  const applyCronPreset = (expr: string) => {
    if (!expr) return;
    const tzMatch = cronSchedule.trim().match(/^((?:CRON_TZ|TZ)=\S+)\s+/);
    const prefix = tzMatch ? `${tzMatch[1]} ` : 'CRON_TZ=Europe/Athens ';
    setCronSchedule(`${prefix}${expr}`);
  };

  const handleSave = async (syncPaths = false) => {
    if (!active) return;
    await onSaveTask({
      sidecarId: active.sidecarId,
      displayName,
      description,
      enabled,
      cronSchedule,
      reuseConversation,
      prompt,
      workspaceUris: workspaceUrisText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean),
      accessGrants: accessGrantsText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean),
      projectId: projectId || null,
      syncPathsToProject: syncPaths,
    });
  };

  if (tasks.length === 0) {
    return (
      <div className="card">
        <div className="card-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Clock size={15} /> Scheduled Tasks &amp; Automations
          </span>
          <button className="btn sm" disabled={busy} onClick={() => void onRefresh()}>
            <RefreshCw size={12} /> Refresh
          </button>
        </div>
        <div className="stat-label" style={{ padding: '12px 4px' }}>
          No scheduled sidecars (<span className="mono">"builtin": "schedule"</span>) detected in{' '}
          <span className="mono">~/.gemini/config/sidecars/*/sidecar.json</span>.
        </div>
      </div>
    );
  }

  return (
    <div className="two-col" style={{ gridTemplateColumns: 'minmax(280px, 340px) 1fr' }}>
      {/* Left column: Detected tasks & spawned conversations */}
      <div className="list-stack" style={{ gap: 10 }}>
        <div className="card">
          <div className="card-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Clock size={14} /> Scheduled Tasks ({tasks.length})
            </span>
            <button className="btn sm" disabled={busy} onClick={() => void onRefresh()}>
              <RefreshCw size={12} />
            </button>
          </div>

          <div className="list-stack" style={{ gap: 6 }}>
            {tasks.map((task) => {
              const isSel = active?.sidecarId === task.sidecarId;
              return (
                <button
                  key={task.sidecarId}
                  type="button"
                  onClick={() => setSelectedId(task.sidecarId)}
                  className={`list-row ${isSel ? 'selected' : ''}`}
                  style={{
                    textAlign: 'left',
                    flexDirection: 'column',
                    alignItems: 'stretch',
                    gap: 5,
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center' }}>
                    <strong>{task.displayName}</strong>
                    <span className={`badge ${task.enabled ? 'success' : ''}`}>
                      {task.enabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--fg-warning)' }}>
                    {task.cronSchedule}
                  </div>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {task.projectName && (
                      <span className="badge info">Project: {task.projectName}</span>
                    )}
                    {task.hasLegacyPathMismatch && (
                      <span className="badge danger">PATH MISMATCH</span>
                    )}
                    <span className="badge">
                      {task.reuseConversation ? 'Reuse Conv' : 'New Conv / Run'}
                    </span>
                  </div>
                  <div className="stat-label" style={{ fontSize: 11 }}>
                    {task.spawnedConversationIds.length} run(s)
                    {task.lastRunAt ? ` · Last ${formatTimeAgo(task.lastRunAt)}` : ''}
                    {task.nextExecutionText ? ` · ${task.nextExecutionText}` : ''}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {active && (
          <div className="card">
            <div className="card-header">
              <span>Spawned Conversations ({active.spawnedConversationIds.length})</span>
              {active.projectId && (
                <button
                  className="btn sm"
                  onClick={() => onJumpToProject(active.projectId!)}
                  title="Open linked project in Projects tab"
                >
                  <FolderKanban size={12} /> View Project
                </button>
              )}
            </div>

            <div className="list-stack" style={{ gap: 6, maxHeight: 280, overflowY: 'auto' }}>
              {active.recentRuns.length === 0 ? (
                <div className="stat-label">No recorded run events in sidecar_data yet.</div>
              ) : (
                active.recentRuns.map((run) => {
                  const conv = convMap.get(run.conversationId.toLowerCase());
                  const isRunning = conv?.runState === 'RUN_STATE_RUNNING';
                  const targetProj = conv?.projectId || active.projectId || 'ALL';
                  return (
                    <div
                      key={`${run.conversationId}-${run.timestampIso}`}
                      className="list-row"
                      style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center' }}>
                        <span className="truncate" style={{ fontWeight: 600 }}>
                          {conv?.title || run.title || run.conversationId.slice(0, 8)}
                        </span>
                        {isRunning ? (
                          <span className="badge warning">RUNNING</span>
                        ) : (
                          <span className="badge">{run.timestampIso ? formatTimeAgo(run.timestampIso) : '—'}</span>
                        )}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span className="mono stat-label" style={{ fontSize: 10 }}>
                          {run.conversationId.slice(0, 8)}
                          {run.error ? ` · ERR: ${run.error}` : ''}
                        </span>
                        <button
                          className="btn sm"
                          onClick={() => onJumpToConversation(targetProj, run.conversationId)}
                        >
                          Inspect
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right column: Schedule & Sidecar Editor */}
      {active && (
        <div className="card">
          <div className="card-header">
            <span>
              Edit Schedule: <span className="mono">{active.sidecarId}</span>
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {active.projectId && active.projectWorkspacePath && (
                <button
                  className="btn sm warning"
                  disabled={busy}
                  onClick={() => void handleSave(true)}
                  title="Update prompt, workspace_uris, and access_grants to match the linked project folder"
                >
                  <Wand2 size={12} /> Sync Paths to Project
                </button>
              )}
              <button
                className="btn sm primary"
                disabled={busy}
                onClick={() => void handleSave(false)}
              >
                <Save size={12} /> Save Schedule
              </button>
            </div>
          </div>

          {active.hasLegacyPathMismatch && (
            <div className="banner danger" style={{ fontSize: 11 }}>
              <AlertTriangle size={14} style={{ flexShrink: 0 }} />
              <div>
                <strong>Legacy Path Mismatch Detected:</strong> Sidecar references differ from linked project{' '}
                <span className="mono">{active.projectWorkspacePath}</span> ({active.legacyPathDetails.join('; ')}).
                Click <strong>Sync Paths to Project</strong> to update automatically.
              </div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Display Name
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Linked Project
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">(Unlinked)</option>
                {editableProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id.slice(0, 8)})
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Cron Preset
              <select value="" onChange={(e) => applyCronPreset(e.target.value)}>
                <option value="">Choose preset...</option>
                {CRON_PRESETS.map((p) => (
                  <option key={p.expr} value={p.expr}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Cron Schedule (with CRON_TZ)
              <input
                className="mono"
                value={cronSchedule}
                onChange={(e) => setCronSchedule(e.target.value)}
                placeholder="CRON_TZ=Europe/Athens 0 */6 * * *"
              />
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, padding: '4px 0', fontSize: 12 }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Enabled in <span className="mono">config.json</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={reuseConversation}
                onChange={(e) => setReuseConversation(e.target.checked)}
              />
              Reuse same conversation (<span className="mono">--reuse-conversation</span>)
            </label>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
            Description
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
            Scheduled Run Prompt
            <textarea
              className="mono"
              rows={5}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              style={{ fontSize: 11, lineHeight: 1.45 }}
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Workspace URIs (one per line)
              <textarea
                className="mono"
                rows={3}
                value={workspaceUrisText}
                onChange={(e) => setWorkspaceUrisText(e.target.value)}
                style={{ fontSize: 11 }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
              Access Grants (one per line)
              <textarea
                className="mono"
                rows={3}
                value={accessGrantsText}
                onChange={(e) => setAccessGrantsText(e.target.value)}
                style={{ fontSize: 11 }}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
};
