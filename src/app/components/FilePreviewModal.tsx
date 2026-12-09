import React, { useState } from 'react';
import { Check, Copy, ExternalLink, FileCode2, FolderOpen } from 'lucide-react';
import type { FilePreviewResult } from '../../shared/types';
import { formatBytes } from '../utils';

interface FilePreviewModalProps {
  preview: FilePreviewResult;
  onClose: () => void;
  onOpenExternal: (filePath: string, action: 'open' | 'reveal') => Promise<void>;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  preview,
  onClose,
  onOpenExternal,
}) => {
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const [launching, setLaunching] = useState<'open' | 'reveal' | null>(null);

  const lines = preview.isBinary || !preview.content ? [] : preview.content.split(/\r?\n/);

  const copyText = async (value: string, which: 'path' | 'content') => {
    try {
      await navigator.clipboard.writeText(value);
      if (which === 'path') {
        setCopiedPath(true);
        setTimeout(() => setCopiedPath(false), 1500);
      } else {
        setCopiedContent(true);
        setTimeout(() => setCopiedContent(false), 1500);
      }
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleLaunch = async (action: 'open' | 'reveal') => {
    setLaunching(action);
    try {
      await onOpenExternal(preview.path, action);
    } finally {
      setLaunching(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box"
        style={{ maxWidth: 880, width: '92vw', maxHeight: '86vh', display: 'flex', flexDirection: 'column', gap: 10 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="card-header" style={{ marginBottom: 0 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <FileCode2 size={16} />
            <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {preview.name}
            </strong>
            <span className="badge info tabular">{formatBytes(preview.bytes)}</span>
            {!preview.isBinary && (
              <span className="badge tabular">{preview.totalLines} lines</span>
            )}
            {preview.truncated && <span className="badge warning">TRUNCATED (256 KB)</span>}
            {preview.isBinary && <span className="badge warning">BINARY</span>}
          </span>
          <button className="btn sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          className="mono"
          style={{
            fontSize: 11,
            padding: '5px 8px',
            background: 'rgba(2, 6, 14, 0.55)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            borderRadius: 3,
            wordBreak: 'break-all',
            color: '#93c5fd',
          }}
        >
          {preview.path}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button
            className="btn sm"
            onClick={() => copyText(preview.path, 'path')}
          >
            {copiedPath ? <Check size={13} /> : <Copy size={13} />}
            {copiedPath ? 'Path Copied' : 'Copy Path'}
          </button>
          {!preview.isBinary && (
            <button
              className="btn sm"
              onClick={() => copyText(preview.content, 'content')}
            >
              {copiedContent ? <Check size={13} /> : <Copy size={13} />}
              {copiedContent ? 'Content Copied' : 'Copy Content'}
            </button>
          )}
          <button
            className="btn sm primary"
            disabled={launching !== null}
            onClick={() => handleLaunch('open')}
          >
            <ExternalLink size={13} />
            {launching === 'open' ? 'Opening...' : 'Open in OS'}
          </button>
          <button
            className="btn sm"
            disabled={launching !== null}
            onClick={() => handleLaunch('reveal')}
          >
            <FolderOpen size={13} />
            {launching === 'reveal' ? 'Opening...' : 'Reveal in Explorer'}
          </button>
        </div>

        {preview.isBinary ? (
          <div className="list-row" style={{ padding: 16 }}>
            <div>
              <strong>Binary or non-UTF-8 file ({preview.ext || 'unknown'})</strong>
              <div className="stat-label" style={{ marginTop: 4 }}>
                Inline text preview is disabled for binary files. Use <strong>Open in OS</strong> or{' '}
                <strong>Reveal in Explorer</strong> above.
              </div>
            </div>
          </div>
        ) : (
          <div
            className="mono"
            style={{
              flex: 1,
              minHeight: 220,
              maxHeight: '56vh',
              overflow: 'auto',
              background: 'rgba(1, 4, 12, 0.88)',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              borderRadius: 4,
              padding: '8px 0',
              fontSize: 12,
              lineHeight: 1.48,
            }}
          >
            {lines.length === 0 ? (
              <div style={{ padding: '8px 12px', opacity: 0.7 }}>(empty file)</div>
            ) : (
              lines.map((line, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '48px 1fr',
                    padding: '0 10px',
                    whiteSpace: 'pre',
                  }}
                >
                  <span
                    className="tabular"
                    style={{
                      color: '#64748b',
                      userSelect: 'none',
                      textAlign: 'right',
                      paddingRight: 12,
                    }}
                  >
                    {idx + 1}
                  </span>
                  <span>{line}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
