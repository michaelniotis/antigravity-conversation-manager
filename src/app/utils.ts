import type { App } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatTimeAgo(iso: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

export function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  if (/^[a-zA-Z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  return `file://${encodeURI(normalized)}`;
}

const ToggleAuxPaneResult = z.object({ isError: z.boolean().optional() }).passthrough();

export async function openFileInAuxPane(
  app: App | null,
  filePath: string,
): Promise<{ ok: boolean; message?: string }> {
  if (!app) return { ok: false, message: 'App not connected' };
  try {
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane' as never,
        params: { tabType: 'fileView', uri: toFileUri(filePath) } as never,
      },
      ToggleAuxPaneResult,
    );
    if (res?.isError) {
      return {
        ok: false,
        message: 'Side-pane file preview is unavailable on this surface (e.g. global full-page view).',
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      message: (err as Error).message || 'Host does not support toggle-aux-pane.',
    };
  }
}

export const GITHUB_URL = 'https://github.com/michaelniotis/antigravity-conversation-manager';

export async function openExternalUrl(app: App | null, url: string): Promise<void> {
  try {
    const opener = (app as unknown as { openLink?: (opts: { url: string }) => Promise<unknown> } | null)?.openLink;
    if (opener) {
      await opener.call(app, { url });
      return;
    }
  } catch {
    // Fallback below
  }
  if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function extractStructured<T>(result: unknown): T | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as { structuredContent?: unknown; isError?: boolean; content?: Array<{ text?: string }> };
  if (r.isError) {
    const msg = r.content?.map((c) => c.text).filter(Boolean).join('\n') || 'Tool call failed';
    throw new Error(msg);
  }
  return (r.structuredContent as T) ?? null;
}
