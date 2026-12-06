import React, { useState } from 'react';
import { Sparkles, Trash2 } from 'lucide-react';
import type { GarbageReport } from '../../shared/types';
import { formatBytes } from '../utils';

interface CleanGarbageModalProps {
  report: GarbageReport;
  lsConnected: boolean;
  busy: boolean;
  onClose: () => void;
  onClean: (opts: {
    cleanGhosts: boolean;
    cleanLocks: boolean;
    cleanBackups: boolean;
    cleanOrphans: boolean;
  }) => Promise<void>;
}

export const CleanGarbageModal: React.FC<CleanGarbageModalProps> = ({
  report,
  lsConnected,
  busy,
  onClose,
  onClean,
}) => {
  const [cleanGhosts, setCleanGhosts] = useState(report.ghostIds.length > 0);
  const [cleanLocks, setCleanLocks] = useState(report.deadLocks.length > 0);
  const [cleanBackups, setCleanBackups] = useState(report.staleBackups.length > 0);
  const [cleanOrphans, setCleanOrphans] = useState(false);

  const nothingSelected =
    (!cleanGhosts || report.ghostIds.length === 0) &&
    (!cleanLocks || report.deadLocks.length === 0) &&
    (!cleanBackups || report.staleBackups.length === 0) &&
    (!cleanOrphans || report.orphanIds.length === 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 580 }} onClick={(e) => e.stopPropagation()}>
        <div className="card-header">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Sparkles size={15} /> Clean Garbage &amp; Stale Metadata
          </span>
          <button className="btn sm" onClick={onClose}>
            Cancel
          </button>
        </div>

        <div className="list-stack" style={{ gap: 8 }}>
          <label className="list-row" style={{ cursor: 'pointer' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={cleanGhosts}
                disabled={report.ghostIds.length === 0}
                onChange={(e) => setCleanGhosts(e.target.checked)}
              />
              <div>
                <strong>Dead Ghost &amp; Subagent Stubs</strong>
                <div className="stat-label">
                  Removes 0 B UUID stubs from SQLite &amp; <span className="mono">agyhub_summaries_proto.pb</span> ({report.protoCacheHits} in proto cache)
                </div>
              </div>
            </div>
            <span className={`badge ${report.ghostIds.length > 0 ? 'warning' : ''} tabular`}>
              {report.ghostIds.length} stubs
            </span>
          </label>

          <label className="list-row" style={{ cursor: 'pointer' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={cleanLocks}
                disabled={report.deadLocks.length === 0}
                onChange={(e) => setCleanLocks(e.target.checked)}
              />
              <div>
                <strong>Dead Presence Lock Files</strong>
                <div className="stat-label">
                  Removes stale <span className="mono">presence/*.lock</span> markers with no active conversation
                </div>
              </div>
            </div>
            <span className="badge tabular">{report.deadLocks.length} locks</span>
          </label>

          <label className="list-row" style={{ cursor: 'pointer' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={cleanBackups}
                disabled={report.staleBackups.length === 0}
                onChange={(e) => setCleanBackups(e.target.checked)}
              />
              <div>
                <strong>Stale SQLite / Proto Backups</strong>
                <div className="stat-label">
                  Keeps newest 3 <span className="mono">.bak-*</span> snapshots per DB and deletes older copies
                </div>
              </div>
            </div>
            <span className="badge info tabular">
              {report.staleBackups.length} ({formatBytes(report.staleBackupBytes)})
            </span>
          </label>

          <label className="list-row" style={{ cursor: 'pointer' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={cleanOrphans}
                disabled={report.orphanIds.length === 0}
                onChange={(e) => setCleanOrphans(e.target.checked)}
              />
              <div>
                <strong>Orphan brain/ Folders (Optional — Contains Disk Files)</strong>
                <div className="stat-label">
                  Deletes unindexed <span className="mono">brain/&lt;uuid&gt;/</span> directories missing from SQLite
                </div>
              </div>
            </div>
            <span className={`badge ${report.orphanIds.length > 0 ? 'danger' : ''} tabular`}>
              {report.orphanIds.length} ({formatBytes(report.orphanBytes)})
            </span>
          </label>
        </div>

        {!lsConnected && report.ghostIds.length > 0 && (
          <div className="banner info">
            Cleans SQLite + <span className="mono">agyhub_summaries_proto.pb</span> cleanly. If Antigravity is currently open and flushes its in-memory cache on exit, click <strong>Clean Garbage</strong> once more (or run while closed).
          </div>
        )}

        <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn danger"
            disabled={busy || nothingSelected}
            onClick={async () => {
              await onClean({ cleanGhosts, cleanLocks, cleanBackups, cleanOrphans });
              onClose();
            }}
          >
            <Trash2 size={12} /> Clean Selected Garbage
          </button>
        </div>
      </div>
    </div>
  );
};
