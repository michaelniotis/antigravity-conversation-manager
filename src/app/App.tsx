import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  Clock,
  Coins,
  FolderKanban,
  FolderTree,
  HardDrive,
  LayoutDashboard,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { useApp, useDocumentTheme, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import type {
  ArchiveMode,
  ArchivedManifestRecord,
  ArtifactItem,
  BackupRecord,
  CleanGarbageResult,
  ConversationEntry,
  DeleteEmptyProjectsResult,
  ExportConversationResult,
  FilePreviewResult,
  FolderTreeResult,
  FolderTreeScopeKind,
  LlmExportOptions,
  LlmExportResult,
  OpenManagerPayload,
  ProjectArtifactsSyncResult,
  ProjectSummary,
  RepairLinksResult,
  TabId,
  TokenMetricsOverview,
  TranscriptPreviewResult,
  TranscriptSearchMatch,
  UpdateScheduledTaskInput,
  VaultSkillsOverview,
} from '../shared/types';
import { APP_VERSION } from '../shared/types';
import { extractStructured, GITHUB_URL, openExternalUrl, openFileInAuxPane } from './utils';
import { SCROLLER_FONTS, type ScrollerFontId } from './assets/scrollerBitmapFont';
import { AMIGA_TRACKS } from './assets/tracks';
import { type XmRepeatMode } from './audio/xmParser';
import { decodeBase64Bytes, parseModuleBytes, XmAudioPlayer } from './audio/xmPlayer';
import { AmigaHeroBanner } from './components/AmigaHeroBanner';
import { AmigaMenuRail, type AmigaMenuAction } from './components/AmigaMenuRail';
import { AppLogoIcon } from './components/AppLogoIcon';
import { CleanGarbageModal } from './components/CleanGarbageModal';
import { FilePreviewModal } from './components/FilePreviewModal';
import { DashboardTab } from './components/DashboardTab';
import { ProjectsTab } from './components/ProjectsTab';
import { ScheduledTab } from './components/ScheduledTab';
import { TokensTab } from './components/TokensTab';
import { VaultTab } from './components/VaultTab';
import { ArtifactsTab } from './components/ArtifactsTab';
import { FolderTreesTab } from './components/FolderTreesTab';
import { ConfigTab } from './components/ConfigTab';

export const App: React.FC = () => {
  const [payload, setPayload] = useState<OpenManagerPayload | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [navFilter, setNavFilter] = useState<{
    projectId?: string;
    conversationId?: string;
    treeScopeKind?: FolderTreeScopeKind;
    treeTargetId?: string;
    treeFolderPath?: string;
    scheduledSidecarId?: string;
  }>({});
  const [busy, setBusy] = useState(false);
  const [showCleanGarbage, setShowCleanGarbage] = useState(false);
  const [viewMode, setViewMode] = useState<'amiga' | 'original'>(() => {
    try {
      return window.localStorage.getItem('agy_cm_view_mode') === 'original' ? 'original' : 'amiga';
    } catch {
      return 'amiga';
    }
  });
  const [crtFx, setCrtFx] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('agy_cm_crt_fx') !== 'off';
    } catch {
      return true;
    }
  });
  const [musicEnabled, setMusicEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('agy_cm_music') !== 'off';
    } catch {
      return true;
    }
  });
  const [musicVolume, setMusicVolume] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('agy_cm_music_vol'));
      return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 0.65;
    } catch {
      return 0.65;
    }
  });
  const [musicState, setMusicState] = useState<'playing' | 'blocked' | 'paused'>('paused');
  const [repeatMode, setRepeatMode] = useState<XmRepeatMode>(() => {
    try {
      const saved = window.localStorage.getItem('agy_cm_music_rpt');
      return saved === 'pattern' || saved === 'off' ? saved : 'song';
    } catch {
      return 'song';
    }
  });
  const [trackIndex, setTrackIndex] = useState<number>(() => {
    try {
      const savedId = window.localStorage.getItem('agy_cm_music_track');
      const idx = AMIGA_TRACKS.findIndex((t) => t.id === savedId);
      return idx >= 0 ? idx : 0;
    } catch {
      return 0;
    }
  });
  const activeTrack = AMIGA_TRACKS[trackIndex] ?? AMIGA_TRACKS[0];
  const [musicPos, setMusicPos] = useState<{ order: number; totalOrders: number }>({
    order: 0,
    totalOrders: 64,
  });
  const [vuLevels, setVuLevels] = useState<number[]>([]);
  const playerRef = useRef<XmAudioPlayer | null>(null);
  const [toast, setToast] = useState<{ kind: 'info' | 'success' | 'warning' | 'danger'; text: string } | null>(null);
  const [filePreview, setFilePreview] = useState<FilePreviewResult | null>(null);
  const [scrollerFont, setScrollerFont] = useState<ScrollerFontId>(() => {
    try {
      const saved = window.localStorage.getItem('agy_cm_scroller_font');
      return SCROLLER_FONTS.some((f) => f.id === saved) ? (saved as ScrollerFontId) : 'blue-dither';
    } catch {
      return 'blue-dither';
    }
  });
  const updateScrollerFont = useCallback((font: ScrollerFontId) => {
    setScrollerFont(font);
    try {
      window.localStorage.setItem('agy_cm_scroller_font', font);
    } catch {
      // ignore storage failures
    }
  }, []);

  const createPlayerForTrack = useCallback(
    (trackIdx: number): XmAudioPlayer | null => {
      const track = AMIGA_TRACKS[trackIdx] ?? AMIGA_TRACKS[0];
      try {
        const mod = parseModuleBytes(decodeBase64Bytes(track.base64));
        const player = new XmAudioPlayer(mod);
        player.setVolume(musicVolume);
        player.setRepeatMode(repeatMode);
        player.onEnded = () => {
          setMusicEnabled(false);
          setMusicState('paused');
          setVuLevels([]);
          setMusicPos({ order: 0, totalOrders: mod.songLength });
        };
        playerRef.current = player;
        setMusicPos({ order: 0, totalOrders: mod.songLength });
        return player;
      } catch {
        return null;
      }
    },
    [musicVolume, repeatMode],
  );

  const getPlayer = useCallback((): XmAudioPlayer | null => {
    if (playerRef.current) return playerRef.current;
    return createPlayerForTrack(trackIndex);
  }, [createPlayerForTrack, trackIndex]);

  const cycleTrack = useCallback(async () => {
    const nextIdx = (trackIndex + 1) % AMIGA_TRACKS.length;
    const nextTrack = AMIGA_TRACKS[nextIdx] ?? AMIGA_TRACKS[0];
    const wasPlaying = Boolean(playerRef.current?.isPlaying()) || musicEnabled;
    playerRef.current?.dispose();
    playerRef.current = null;
    setVuLevels([]);
    setTrackIndex(nextIdx);
    try {
      window.localStorage.setItem('agy_cm_music_track', nextTrack.id);
    } catch {
      // ignore storage failures
    }
    const nextPlayer = createPlayerForTrack(nextIdx);
    if (nextPlayer && wasPlaying) {
      const nextState = await nextPlayer.start();
      setMusicState(nextState);
    } else {
      setMusicState('paused');
    }
  }, [createPlayerForTrack, musicEnabled, trackIndex]);

  const seekOrder = useCallback(
    (delta: number) => {
      const player = getPlayer();
      if (!player) return;
      const nextOrder = player.seekOrder(delta);
      setMusicPos({ order: nextOrder, totalOrders: player.module.songLength });
    },
    [getPlayer],
  );

  const cycleRepeat = useCallback(() => {
    setRepeatMode((prev) => {
      const next: XmRepeatMode = prev === 'song' ? 'pattern' : prev === 'pattern' ? 'off' : 'song';
      playerRef.current?.setRepeatMode(next);
      try {
        window.localStorage.setItem('agy_cm_music_rpt', next);
      } catch {
        // ignore storage failures
      }
      return next;
    });
  }, []);

  const handleVolumeChange = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setMusicVolume(clamped);
    playerRef.current?.setVolume(clamped);
    try {
      window.localStorage.setItem('agy_cm_music_vol', String(clamped));
    } catch {
      // ignore storage failures
    }
  }, []);

  const toggleMusic = useCallback(async () => {
    const player = getPlayer();
    if (!player) return;
    if (player.isPlaying()) {
      player.stop();
      setMusicEnabled(false);
      setMusicState('paused');
      setVuLevels([]);
      try {
        window.localStorage.setItem('agy_cm_music', 'off');
      } catch {
        // ignore
      }
      return;
    }
    setMusicEnabled(true);
    try {
      window.localStorage.setItem('agy_cm_music', 'on');
    } catch {
      // ignore
    }
    const nextState = await player.start();
    setMusicState(nextState);
  }, [getPlayer]);

  useEffect(() => {
    if (!musicEnabled) {
      playerRef.current?.stop();
      setMusicState('paused');
      return;
    }
    const player = getPlayer();
    if (!player) return;
    let cancelled = false;
    void player.start().then((state) => {
      if (!cancelled) setMusicState(state);
    });

    const unlock = () => {
      if (!playerRef.current) return;
      void playerRef.current.tryResume().then((state) => {
        if (!cancelled) setMusicState(state);
      });
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [getPlayer, musicEnabled]);

  useEffect(() => {
    if (musicState !== 'playing') return;
    const timer = window.setInterval(() => {
      if (playerRef.current) {
        setVuLevels(playerRef.current.getSpectrumBands(21));
        const info = playerRef.current.getPositionInfo();
        setMusicPos((prev) =>
          prev.order === info.order && prev.totalOrders === info.totalOrders
            ? prev
            : { order: info.order, totalOrders: info.totalOrders },
        );
      }
    }, 50);
    return () => window.clearInterval(timer);
  }, [musicState]);

  useEffect(() => {
    return () => {
      playerRef.current?.dispose();
      playerRef.current = null;
    };
  }, []);

  const updateViewMode = useCallback((mode: 'amiga' | 'original') => {
    setViewMode(mode);
    try {
      window.localStorage.setItem('agy_cm_view_mode', mode);
    } catch {
      // ignore storage failures
    }
  }, []);

  const toggleCrtFx = useCallback(() => {
    setCrtFx((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('agy_cm_crt_fx', next ? 'on' : 'off');
      } catch {
        // ignore storage failures
      }
      return next;
    });
  }, []);

  const { app, isConnected, error } = useApp({
    appInfo: { name: 'Conversation Manager', version: APP_VERSION },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolinput = (input) => {
        const args = (input.arguments ?? {}) as {
          tab?: TabId;
          projectId?: string;
          conversationId?: string;
        };
        if (args.tab) setActiveTab(args.tab);
        if (args.projectId || args.conversationId) {
          setNavFilter({ projectId: args.projectId, conversationId: args.conversationId });
        }
      };

      createdApp.ontoolresult = (result) => {
        const sc = result.structuredContent as Partial<OpenManagerPayload> | undefined;
        if (!sc) return;
        if (sc.selectedProjectId || sc.selectedConversationId) {
          setNavFilter({
            projectId: sc.selectedProjectId,
            conversationId: sc.selectedConversationId,
          });
        }
        if (sc.overview && sc.projects && sc.conversations && sc.vaultOverview) {
          setPayload(sc as OpenManagerPayload);
          if (sc.initialTab) setActiveTab(sc.initialTab);
        } else if (sc.vaultOverview) {
          setPayload((prev) =>
            prev ? { ...prev, vaultOverview: sc.vaultOverview as VaultSkillsOverview } : prev,
          );
          if (sc.initialTab) setActiveTab(sc.initialTab);
        } else if (sc.initialTab) {
          setActiveTab(sc.initialTab);
        }
      };

      createdApp.onerror = (err) => {
        setToast({ kind: 'danger', text: err.message });
      };
    },
  });

  useHostStyles(app, app?.getHostContext());
  useDocumentTheme();

  const hostCaps = app?.getHostCapabilities();
  const canUpdateContext = Boolean(hostCaps?.updateModelContext);
  const canSendMessage = Boolean(hostCaps?.message);

  const callAppTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown>): Promise<T | null> => {
      if (!app) throw new Error('MCP App bridge not connected.');
      const res = await app.callServerTool({ name, arguments: args });
      return extractStructured<T>(res);
    },
    [app],
  );

  const handleOpenFile = useCallback(
    async (filePath: string, opts?: { silentOnError?: boolean }): Promise<void> => {
      const res = await openFileInAuxPane(app, filePath);
      if (res.ok) return;
      try {
        const prev = await callAppTool<{ preview?: FilePreviewResult }>('read_file_preview', {
          path: filePath,
        });
        if (prev?.preview) {
          setFilePreview(prev.preview);
          return;
        }
      } catch (err) {
        if (!opts?.silentOnError) {
          setToast({ kind: 'danger', text: (err as Error).message });
        }
        return;
      }
      if (!opts?.silentOnError) {
        setToast({ kind: 'info', text: `${res.message} Path: ${filePath}` });
      }
    },
    [app, callAppTool],
  );

  const refreshAll = useCallback(
    async (opts?: { tab?: TabId; workspacePath?: string }) => {
      setBusy(true);
      try {
        const data = await callAppTool<OpenManagerPayload>('app_refresh_all', {
          tab: opts?.tab ?? activeTab,
          workspacePath: opts?.workspacePath ?? payload?.vaultOverview.selectedWorkspace ?? undefined,
        });
        if (data) setPayload(data);
      } catch (err) {
        setToast({ kind: 'danger', text: (err as Error).message });
      } finally {
        setBusy(false);
      }
    },
    [activeTab, callAppTool, payload?.vaultOverview.selectedWorkspace],
  );

  const loadScopedArtifacts = useCallback(
    async (opts: { projectId?: string; conversationId?: string }) => {
      setBusy(true);
      try {
        const res = await callAppTool<{
          artifacts?: ArtifactItem[];
          archiveManifest?: ArchivedManifestRecord[];
        }>('app_scan_artifacts', {
          action: 'scan',
          projectId: opts.projectId && opts.projectId !== 'ALL' ? opts.projectId : undefined,
          conversationId: opts.conversationId?.trim() || undefined,
        });
        if (res?.artifacts || res?.archiveManifest) {
          setPayload((prev) =>
            prev
              ? {
                  ...prev,
                  artifacts: res.artifacts ?? prev.artifacts,
                  archiveManifest: res.archiveManifest ?? prev.archiveManifest,
                }
              : prev,
          );
        }
      } catch (err) {
        setToast({ kind: 'danger', text: (err as Error).message });
      } finally {
        setBusy(false);
      }
    },
    [callAppTool],
  );

  const handleNavigate = useCallback(
    (
      tab: TabId,
      opts?: {
        projectId?: string;
        conversationId?: string;
        treeScopeKind?: FolderTreeScopeKind;
        treeTargetId?: string;
        treeFolderPath?: string;
        scheduledSidecarId?: string;
      },
    ) => {
      setNavFilter(opts ?? {});
      setActiveTab(tab);
    },
    [],
  );

  const handleAmigaSelect = useCallback(
    (action: AmigaMenuAction) => {
      switch (action) {
        case 'dashboard':
          handleNavigate('dashboard');
          break;
        case 'all_conversations':
          handleNavigate('projects', { projectId: 'ALL' });
          break;
        case 'projects':
          handleNavigate('projects');
          break;
        case 'tokens':
          handleNavigate('tokens');
          break;
        case 'scheduled':
          handleNavigate('scheduled');
          break;
        case 'vault':
          handleNavigate('vault');
          break;
        case 'artifacts':
          handleNavigate('artifacts');
          break;
        case 'trees':
          handleNavigate('trees');
          break;
        case 'clean_garbage':
          setShowCleanGarbage(true);
          break;
        case 'config':
          handleNavigate('config');
          break;
        case 'sync':
          void refreshAll();
          break;
        case 'toggle_music':
          void toggleMusic();
          break;
        case 'toggle_crt':
          toggleCrtFx();
          break;
        case 'switch_original':
          updateViewMode('original');
          break;
      }
    },
    [handleNavigate, refreshAll, toggleCrtFx, toggleMusic, updateViewMode],
  );

  useEffect(() => {
    const tabSequence: AmigaMenuAction[] = [
      'dashboard',
      'all_conversations',
      'projects',
      'tokens',
      'scheduled',
      'vault',
      'artifacts',
      'trees',
      'config',
    ];
    const currentIdx = (): number => {
      if (activeTab === 'dashboard') return 0;
      if (activeTab === 'projects') return navFilter.projectId === 'ALL' ? 1 : 2;
      if (activeTab === 'vault') return 3;
      if (activeTab === 'artifacts') return 4;
      if (activeTab === 'trees') return 5;
      if (activeTab === 'config') return 6;
      return 0;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (showCleanGarbage) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (viewMode === 'amiga' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const cur = currentIdx();
        const next =
          e.key === 'ArrowDown'
            ? (cur + 1) % tabSequence.length
            : (cur - 1 + tabSequence.length) % tabSequence.length;
        handleAmigaSelect(tabSequence[next]);
      } else if (e.key === 'v' || e.key === 'V') {
        updateViewMode(viewMode === 'amiga' ? 'original' : 'amiga');
      } else if (e.key === 'm' || e.key === 'M') {
        void toggleMusic();
      } else if (e.key === '[') {
        seekOrder(-1);
      } else if (e.key === ']') {
        seekOrder(1);
      } else if (e.key === 'r' || e.key === 'R') {
        cycleRepeat();
      } else if (viewMode === 'amiga' && (e.key === 'c' || e.key === 'C')) {
        toggleCrtFx();
      } else if (viewMode === 'amiga' && (e.key === 'g' || e.key === 'G')) {
        setShowCleanGarbage(true);
      } else if (viewMode === 'amiga' && e.key === 'F5') {
        e.preventDefault();
        void refreshAll();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTab,
    cycleRepeat,
    handleAmigaSelect,
    navFilter.projectId,
    refreshAll,
    seekOrder,
    showCleanGarbage,
    toggleCrtFx,
    toggleMusic,
    updateViewMode,
    viewMode,
  ]);

  if (error) {
    return (
      <div className="main-content">
        <div className="banner danger">Connection error: {error.message}</div>
      </div>
    );
  }

  if (!isConnected || !payload) {
    return (
      <div className="main-content">
        <div className="card">
          <div className="card-header">
            <span>Conversation Manager</span>
            <RefreshCw size={14} />
          </div>
          <div className="stat-label">
            {isConnected ? 'Loading ~/.gemini storage & project inventory...' : 'Connecting to Antigravity host...'}
          </div>
          {isConnected && (
            <button className="btn primary" onClick={() => refreshAll()}>
              Load Inventory
            </button>
          )}
        </div>
      </div>
    );
  }

  const garbageReport = payload.overview.garbageReport;
  const garbageCount = garbageReport
    ? garbageReport.ghostIds.length +
      garbageReport.deadLocks.length +
      garbageReport.staleBackups.length +
      garbageReport.orphanIds.length
    : 0;

  const mainBody = (
    <>
      {toast && (
        <div className={`banner ${toast.kind}`}>
          <span>{toast.text}</span>
          <button className="btn sm" onClick={() => setToast(null)}>
            Dismiss
          </button>
        </div>
      )}

      {activeTab === 'dashboard' && (
        <DashboardTab
          overview={payload.overview}
          tokenOverview={payload.tokenOverview}
          canSendMessage={canSendMessage}
          viewMode={viewMode}
          onOpenLink={(url) => void openExternalUrl(app, url)}
          onNavigate={handleNavigate}
          onOpenCleanGarbage={() => setShowCleanGarbage(true)}
        />
      )}

      {activeTab === 'projects' && (
        <ProjectsTab
          projects={payload.projects}
          conversations={payload.conversations}
          backups={payload.backups ?? []}
          unregisteredFolders={payload.unregisteredFolders ?? []}
          projectsRoot={payload.overview.config.projectsRoot}
          backupRoot={payload.overview.config.backupRoot}
          lsConnected={payload.overview.lsConnected}
          canUpdateContext={canUpdateContext}
          canSendMessage={canSendMessage}
          initialProjectId={navFilter.projectId}
          initialConversationId={navFilter.conversationId}
          busy={busy}
          garbageCount={garbageCount}
          onOpenCleanGarbage={() => setShowCleanGarbage(true)}
            onPreviewTranscript={async (conversationId, offset, query) => {
              const res = await callAppTool<TranscriptPreviewResult>('app_preview_transcript', {
                conversationId,
                offset,
                limit: 40,
                query: query || undefined,
              });
              if (!res) throw new Error('Empty transcript result');
              return res;
            }}
            onUpdateConversation={async (conversationId, annotations) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_conversation', {
                  action: 'update',
                  conversationId,
                  annotations,
                });
                setToast({ kind: 'success', text: 'Conversation updated.' });
                await refreshAll({ tab: 'projects' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onForkConversation={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ result?: { copiedFiles?: number } }>(
                  'app_manage_conversation',
                  {
                    action: 'fork',
                    conversationId: params.sourceConversationId,
                    targetProjectId: params.targetProjectId,
                    newTitle: params.newTitle,
                    tags: params.tags,
                    copyPlansAndScratch: params.copyPlansAndScratch,
                  },
                );
                setToast({
                  kind: 'success',
                  text: `Forked conversation into project (${res?.result?.copiedFiles ?? 0} plan/scratch files copied).`,
                });
                await refreshAll({ tab: 'projects' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onDeleteConversation={async (conversationId, confirmId, createBackupFirst) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  result?: { mode?: string; note?: string };
                  backupRecord?: { archivePath?: string } | null;
                }>('app_manage_conversation', {
                  action: 'delete',
                  conversationId,
                  confirmId,
                  createBackupFirst,
                });
                const backedUp = res?.backupRecord?.archivePath
                  ? ` Backup saved to ${res.backupRecord.archivePath}.`
                  : '';
                const isLocal = res?.result?.mode === 'local_delete';
                setToast({
                  kind: isLocal ? 'warning' : 'success',
                  text: isLocal
                    ? `Deleted local files for ${conversationId}.${backedUp} Note: Antigravity's running cache may restore an empty ghost entry on restart unless deleted via Side Panel (+) chat or Antigravity's sidebar.`
                    : `Deleted conversation ${conversationId}.${backedUp}`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onCreateProject={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ createdProject?: ProjectSummary }>('create_project', params);
                if (res?.createdProject?.id) {
                  setNavFilter({ projectId: res.createdProject.id });
                }
                setToast({
                  kind: 'success',
                  text: `Created project "${params.name}" at ${res?.createdProject?.workspacePaths?.[0] || params.folderPath}.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onMoveConversation={async (params) => {
              setBusy(true);
              try {
                await callAppTool('move_conversation_to_project', params);
                setNavFilter({ projectId: params.targetProjectId });
                setToast({
                  kind: 'success',
                  text: `Moved conversation into target project (${params.mode}).`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onMigrateProject={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  migrationResult?: { cleanupWarning?: string | null };
                }>('migrate_project_folder', params);
                setNavFilter({ projectId: params.projectId });
                const warn = res?.migrationResult?.cleanupWarning;
                setToast({
                  kind: warn ? 'warning' : 'success',
                  text: warn
                    ? `Migrated project folder to ${params.targetFolderPath}. Note: ${warn}`
                    : `Migrated project folder to ${params.targetFolderPath} (${params.sourceMode}).`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onRenameUpdateProject={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  migrationResult?: { cleanupWarning?: string | null };
                }>('rename_update_project', params);
                setNavFilter({ projectId: params.projectId });
                const warn = res?.migrationResult?.cleanupWarning;
                setToast({
                  kind: warn ? 'warning' : 'success',
                  text: warn
                    ? `Updated "${params.name || params.projectId}" & migrated folder. Note: ${warn}`
                    : `Renamed project "${params.name || params.projectId}"${params.targetFolderPath ? ` → ${params.targetFolderPath}` : ''}.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onAddProjectFolder={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ updatedProject?: ProjectSummary }>(
                  'app_manage_project_folders',
                  {
                    action: 'add',
                    projectId: params.projectId,
                    folderPath: params.folderPath,
                    createFolderIfMissing: params.createFolderIfMissing,
                    makePrimary: params.makePrimary,
                  },
                );
                setNavFilter({ projectId: params.projectId });
                setToast({
                  kind: 'success',
                  text: `Attached folder "${params.folderPath}" to "${res?.updatedProject?.name || params.projectId}" (${res?.updatedProject?.workspacePaths.length ?? ''} folder(s)).`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
                throw err;
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onRemoveProjectFolder={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ updatedProject?: ProjectSummary }>(
                  'app_manage_project_folders',
                  {
                    action: 'remove',
                    projectId: params.projectId,
                    folderPath: params.folderPath,
                  },
                );
                setNavFilter({ projectId: params.projectId });
                setToast({
                  kind: 'success',
                  text: `Unlinked "${params.folderPath}" from "${res?.updatedProject?.name || params.projectId}" (disk files untouched).`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
                throw err;
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onSetPrimaryProjectFolder={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ updatedProject?: ProjectSummary }>(
                  'app_manage_project_folders',
                  {
                    action: 'set_primary',
                    projectId: params.projectId,
                    folderPath: params.folderPath,
                  },
                );
                setNavFilter({ projectId: params.projectId });
                setToast({
                  kind: 'success',
                  text: `Set "${params.folderPath}" as primary folder for "${res?.updatedProject?.name || params.projectId}".`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            workspaceBookmarks={payload.overview.config.workspaceBookmarks}
            onNotify={(kind, text) => setToast({ kind, text })}
            onDeleteProject={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  deletedProject?: {
                    deletedName?: string;
                    deletedFolderPath?: string | null;
                    cleanedGarbageCount?: number;
                  };
                }>('app_delete_project', params);
                const label = res?.deletedProject?.deletedName || params.confirmName || params.projectId;
                const cleanedStubs = res?.deletedProject?.cleanedGarbageCount ?? 0;
                setNavFilter({ projectId: 'ALL' });
                setToast({
                  kind: 'success',
                  text: `Deleted project "${label}"${params.deleteFolderFromDisk ? ' and its workspace folder' : ' (folder kept on disk)'}${cleanedStubs > 0 ? ` · cleaned ${cleanedStubs} garbage stub(s)` : ''}.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onDeleteEmptyProjects={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ deleteEmptyResult?: DeleteEmptyProjectsResult }>(
                  'app_delete_empty_projects',
                  params,
                );
                const r = res?.deleteEmptyResult;
                const deletedCount = r?.deleted.length ?? params.projectIds.length;
                const deletedFolders = r?.deleted.filter((d) => d.deletedFolderPath).length ?? 0;
                const cleanedStubs = r?.cleanedGarbageCount ?? 0;
                const skipped = r?.skippedNonEmptyFolders.length ?? 0;
                const errCount = r?.errors.length ?? 0;
                setNavFilter({ projectId: 'ALL' });
                const details: string[] = [];
                if (cleanedStubs > 0) details.push(`${cleanedStubs} garbage stub(s) cleaned`);
                if (deletedFolders > 0) details.push(`${deletedFolders} empty folder(s) removed`);
                if (skipped > 0) details.push(`${skipped} non-empty folder(s) kept on disk`);
                if (errCount > 0) details.push(`${errCount} failed`);
                setToast({
                  kind: errCount > 0 || skipped > 0 ? 'warning' : 'success',
                  text: `Deleted ${deletedCount} empty project(s)${details.length ? ` (${details.join(', ')})` : ''}.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onOpenConfig={() => setActiveTab('config')}
            onBackupConversation={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ backupRecord?: BackupRecord }>(
                  'backup_storage_item',
                  {
                    kind: 'conversation',
                    targetId: params.conversationId,
                    format: params.format,
                    outputDir: params.outputDir,
                  },
                );
                setToast({
                  kind: 'success',
                  text: `Backup saved: ${res?.backupRecord?.archivePath || 'complete'}`,
                });
                await refreshAll({ tab: 'projects' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onBackupProject={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ backupRecord?: BackupRecord }>(
                  'backup_storage_item',
                  {
                    kind: 'project',
                    targetId: params.projectId,
                    format: params.format,
                    includeWorkspace: params.includeWorkspace,
                    excludeHeavyBuildDirs: params.excludeHeavyBuildDirs,
                    outputDir: params.outputDir,
                  },
                );
                setToast({
                  kind: 'success',
                  text: `Project backup saved: ${res?.backupRecord?.archivePath || 'complete'}`,
                });
                await refreshAll({ tab: 'projects' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onRequestLiveDeleteViaChat={
              canSendMessage
                ? async (conv: ConversationEntry, createBackupFirst: boolean) => {
                    if (!app) return;
                    setBusy(true);
                    try {
                      if (createBackupFirst) {
                        await callAppTool('backup_storage_item', {
                          kind: 'conversation',
                          targetId: conv.id,
                          format: 'zip',
                        });
                      }
                      const sendRes = await app.sendMessage({
                        role: 'user',
                        content: [
                          {
                            type: 'text',
                            text: `Permanently delete conversation ${conv.id} ("${conv.title}") using ConversationService/DeleteConversation so it is removed from Antigravity's memory, proto summary cache, SQLite, and disk.`,
                          },
                        ],
                      });
                      if (sendRes.isError) {
                        setToast({
                          kind: 'danger',
                          text: 'Host rejected chat message for live conversation deletion.',
                        });
                      } else {
                        setToast({
                          kind: 'success',
                          text: `Sent live DeleteConversation request to chat agent for "${conv.title}".`,
                        });
                      }
                    } catch (err) {
                      setToast({ kind: 'danger', text: (err as Error).message });
                    } finally {
                      setBusy(false);
                    }
                  }
                : undefined
            }
            onBulkDeleteConversations={async (conversationIds, confirmPhrase, createBackupFirst) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  result?: {
                    mode?: string;
                    deletedIds?: string[];
                    skippedRunning?: string[];
                    errors?: Array<{ id: string; error: string }>;
                  };
                  backupRecords?: unknown[];
                }>('app_bulk_conversations', {
                  action: 'delete',
                  conversationIds,
                  confirmPhrase,
                  createBackupFirst,
                });
                const delCount = res?.result?.deletedIds?.length ?? 0;
                const skipCount = res?.result?.skippedRunning?.length ?? 0;
                const errCount = res?.result?.errors?.length ?? 0;
                const bakCount = res?.backupRecords?.length ?? 0;
                const isLocal = res?.result?.mode === 'local_delete';
                setToast({
                  kind: errCount > 0 || skipCount > 0 || isLocal ? 'warning' : 'success',
                  text: `Bulk deleted ${delCount} conversation(s)${bakCount ? ` (${bakCount} .zip backups saved)` : ''}${skipCount ? `, skipped ${skipCount} running` : ''}${errCount ? `, ${errCount} error(s)` : ''}.${isLocal ? " Note: Antigravity's running cache may restore empty ghosts on restart unless deleted via Side Panel (+) chat." : ''}`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onBulkMoveConversations={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  movedIds?: string[];
                  errors?: Array<{ id: string; error: string }>;
                }>('app_bulk_conversations', {
                  action: 'move',
                  ...params,
                });
                setNavFilter({ projectId: params.targetProjectId });
                const movedCount = res?.movedIds?.length ?? 0;
                const errCount = res?.errors?.length ?? 0;
                setToast({
                  kind: errCount > 0 ? 'warning' : 'success',
                  text: `Bulk moved ${movedCount} conversation(s) into target project${errCount ? ` (${errCount} failed)` : ''}.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onBulkBackupConversations={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  records?: unknown[];
                  errors?: Array<{ id: string; error: string }>;
                }>('app_bulk_conversations', {
                  action: 'backup',
                  ...params,
                });
                const okCount = res?.records?.length ?? 0;
                const errCount = res?.errors?.length ?? 0;
                setToast({
                  kind: errCount > 0 ? 'warning' : 'success',
                  text: `Created ${okCount} compressed backup(s)${errCount ? ` (${errCount} failed)` : ''}.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'projects' });
              }
            }}
            onRequestBulkLiveDeleteViaChat={
              canSendMessage
                ? async (convs, createBackupFirst) => {
                    if (!app || convs.length === 0) return;
                    setBusy(true);
                    try {
                      if (createBackupFirst) {
                        await callAppTool('app_bulk_conversations', {
                          action: 'backup',
                          conversationIds: convs.map((c) => c.id),
                          format: 'zip',
                        });
                      }
                      const listLines = convs
                        .map((c) => `- ${c.id} ("${c.title}")`)
                        .join('\n');
                      const sendRes = await app.sendMessage({
                        role: 'user',
                        content: [
                          {
                            type: 'text',
                            text: `Permanently delete these ${convs.length} conversations using ConversationService/DeleteConversation so they are removed from Antigravity's memory, proto summary cache, SQLite, and disk:\n${listLines}`,
                          },
                        ],
                      });
                      if (sendRes.isError) {
                        setToast({
                          kind: 'danger',
                          text: 'Host rejected chat message for bulk live deletion.',
                        });
                      } else {
                        setToast({
                          kind: 'success',
                          text: `Sent bulk live DeleteConversation request to chat agent for ${convs.length} conversation(s).`,
                        });
                      }
                    } catch (err) {
                      setToast({ kind: 'danger', text: (err as Error).message });
                    } finally {
                      setBusy(false);
                    }
                  }
                : undefined
            }
            onRequestLiveMoveViaChat={
              canSendMessage
                ? async (params: {
                    convs: ConversationEntry[];
                    targetProject: ProjectSummary;
                    copyPlansAndScratch: boolean;
                    archiveOriginal: boolean;
                    deleteOriginal: boolean;
                  }) => {
                    if (!app || params.convs.length === 0) return;
                    setBusy(true);
                    try {
                      const listLines = params.convs
                        .map((c) => `- ${c.id} ("${c.title}")`)
                        .join('\n');
                      const origAction = params.deleteOriginal
                        ? 'permanently delete the original conversation using ConversationService/DeleteConversation'
                        : params.archiveOriginal
                          ? 'archive the original conversation using ConversationService/UpdateConversation {"annotations":{"archived":true}}'
                          : 'leave the original conversation untouched';
                      const copyNote = params.copyPlansAndScratch
                        ? 'recursively copy brain/<oldId>/** (excluding .system_generated) and browser_recordings/<oldId>/** to the new conversation ID'
                        : 'skip copying brain/ or recordings folders';
                      const sendRes = await app.sendMessage({
                        role: 'user',
                        content: [
                          {
                            type: 'text',
                            text: `Safe Re-home these ${params.convs.length} conversation(s) into project "${params.targetProject.name}" (${params.targetProject.id}):\n${listLines}\n\nFor each conversation:\n1. Inspect its title/tags and recent transcript context, then call ConversationService/CreateConversation with projectId "${params.targetProject.id}".\n2. ${copyNote}.\n3. Then ${origAction}.`,
                          },
                        ],
                      });
                      if (sendRes.isError) {
                        setToast({
                          kind: 'danger',
                          text: 'Host rejected chat message for live conversation move.',
                        });
                      } else {
                        setToast({
                          kind: 'success',
                          text: `Sent live Safe Re-home request to chat agent for ${params.convs.length} conversation(s) → "${params.targetProject.name}".`,
                        });
                      }
                    } catch (err) {
                      setToast({ kind: 'danger', text: (err as Error).message });
                    } finally {
                      setBusy(false);
                    }
                  }
                : undefined
            }
            onAttachContextToChat={
              canUpdateContext
                ? async (conv: ConversationEntry) => {
                    if (!app) return;
                    await app.updateModelContext({
                      content: [
                        {
                          type: 'text',
                          text: `Referenced Conversation: ${conv.title} (${conv.id})\nProject: ${conv.projectName} (${conv.workspacePath || conv.projectId})\nBrain Path: ${conv.brainPath || 'none'}`,
                        },
                      ],
                    });
                    setToast({
                      kind: 'info',
                      text: `Attached "${conv.title}" context pill to your next chat message.`,
                    });
                  }
                : undefined
            }
            onJumpToArtifacts={(conversationId, projectId) => {
              handleNavigate('artifacts', { conversationId, projectId });
              void loadScopedArtifacts({ conversationId, projectId });
            }}
            onJumpToTree={(scopeKind, targetId, folderPath) =>
              handleNavigate('trees', {
                treeScopeKind: scopeKind,
                treeTargetId: targetId,
                treeFolderPath: folderPath,
              })
            }
            onJumpToScheduled={(sidecarId) =>
              handleNavigate('scheduled', { scheduledSidecarId: sidecarId })
            }
            onSyncProjectArtifacts={async (projectId) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ result?: ProjectArtifactsSyncResult }>(
                  'sync_project_artifacts',
                  { projectId, relocateExistingBackups: true },
                );
                const r = res?.result;
                setToast({
                  kind: 'success',
                  text: `Synced .artifacts/ for ${r?.syncedProjects.length ?? 0} project(s) (${r?.totalJunctionsCreated ?? 0} junction(s) created, ${r?.totalMovedBackups ?? 0} backup(s) relocated).`,
                });
                await refreshAll({ tab: 'projects' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onRepairLegacyLinks={async (params) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ result?: RepairLinksResult }>(
                  'repair_legacy_links',
                  params,
                );
                const r = res?.result;
                if (!r) throw new Error('Empty link repair response.');
                if (!r.dryRun) {
                  setToast({
                    kind: r.warnings.length > 0 ? 'warning' : 'success',
                    text: `Repaired ${r.totalReplacements} link(s): ${r.chatDbsPatched} chat DB(s) (${r.stepBlobsUpdated} blobs), ${r.brainFilesUpdated} brain, ${r.transcriptFilesUpdated} transcript, ${r.workspaceFilesUpdated} workspace, ${r.skillFilesUpdated} skill file(s).`,
                  });
                  await refreshAll({ tab: 'projects' });
                }
                return r;
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
                throw err;
              } finally {
                setBusy(false);
              }
            }}
            onSearchTranscripts={async (query, projectId) => {
              const res = await callAppTool<{ matches?: TranscriptSearchMatch[] }>(
                'app_search_transcripts',
                {
                  query,
                  projectId: projectId && projectId !== 'ALL' ? projectId : undefined,
                  limit: 50,
                },
              );
              return res?.matches ?? [];
            }}
            onExportConversationMarkdown={async (conversationId) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ exported?: ExportConversationResult }>(
                  'app_export_conversation_markdown',
                  { conversationId },
                );
                const exp = res?.exported;
                if (!exp) throw new Error('Empty export result.');
                try {
                  if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(exp.markdown);
                  }
                } catch {
                  // clipboard optional in webview sandbox
                }
                const opened = await openFileInAuxPane(app, exp.outputPath);
                if (!opened.ok) {
                  await handleOpenFile(exp.outputPath, { silentOnError: true });
                }
                setToast({
                  kind: 'success',
                  text: `Exported ${exp.stepCount} transcript step(s) to ${exp.outputPath}${opened.ok ? ' (opened in editor)' : ''}.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onOpenFile={(filePath) => handleOpenFile(filePath)}
            onExportForLlm={async (options: LlmExportOptions) => {
              const res = await callAppTool<{ result?: LlmExportResult }>(
                'export_for_llm',
                options as unknown as Record<string, unknown>,
              );
              if (!res?.result) throw new Error('LLM export returned an empty result.');
              if (!res.result.dryRun) {
                setToast({
                  kind: res.result.warnings.length > 0 ? 'warning' : 'success',
                  text: `Exported ${res.result.conversationsExported} chat(s) (~${res.result.estimatedTokens.toLocaleString()} est. tokens) to ${res.result.outputPath}`,
                });
              }
              return res.result;
            }}
            onOpenExportPath={async (targetPath: string, action: 'open' | 'reveal') => {
              try {
                const res = await callAppTool<{ message?: string }>('app_open_export_path', {
                  path: targetPath,
                  action,
                });
                if (res?.message) {
                  setToast({ kind: 'info', text: res.message });
                }
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              }
            }}
          />
        )}

        {activeTab === 'vault' && (
          <VaultTab
            vaultOverview={payload.vaultOverview}
            projects={payload.projects}
            busy={busy}
            onOpenConfig={() => setActiveTab('config')}
            onSelectWorkspace={async (workspacePath) => {
              await refreshAll({ tab: 'vault', workspacePath });
            }}
            onLinkSkill={async (skillName, scope, workspacePath) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_vault_skills', {
                  action: 'link',
                  skillName,
                  scope,
                  workspacePath,
                });
                setToast({ kind: 'success', text: `Linked "${skillName}" (${scope}) via NTFS junction.` });
                await refreshAll({ tab: 'vault', workspacePath });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onUnlinkSkill={async (skillName, scope, workspacePath) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_vault_skills', {
                  action: 'unlink',
                  skillName,
                  scope,
                  workspacePath,
                });
                setToast({ kind: 'success', text: `Unlinked "${skillName}" (${scope}).` });
                await refreshAll({ tab: 'vault', workspacePath });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onAdoptLocalSkill={async (skillName) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_vault_skills', {
                  action: 'adopt',
                  skillName,
                });
                setToast({
                  kind: 'success',
                  text: `Adopted "${skillName}" into HDD Vault and replaced local folder with NTFS junction.`,
                });
                await refreshAll({ tab: 'vault' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onCreateSkill={async (skillName, description) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_vault_skills', {
                  action: 'create',
                  skillName,
                  description,
                });
                setToast({ kind: 'success', text: `Created skill scaffold "${skillName}" in HDD Vault.` });
                await refreshAll({ tab: 'vault' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onOpenSkillFile={(filePath) => handleOpenFile(filePath)}
          />
        )}

        {activeTab === 'artifacts' && (
          <ArtifactsTab
            artifacts={payload.artifacts}
            manifest={payload.archiveManifest}
            projects={payload.projects}
            defaultMode={payload.overview.config.defaultArchiveMode}
            initialProjectId={navFilter.projectId}
            initialConversationId={navFilter.conversationId}
            busy={busy}
            onArchiveSelected={async (artifactIds, mode: ArchiveMode, allowActive) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  actionResult?: { archived?: unknown[]; warnings?: string[] };
                }>('app_scan_artifacts', {
                  action: 'archive_selected',
                  artifactIds,
                  mode,
                  allowActiveConversation: allowActive,
                });
                const count = res?.actionResult?.archived?.length ?? 0;
                const warns = res?.actionResult?.warnings ?? [];
                setToast({
                  kind: warns.length > 0 ? 'warning' : 'success',
                  text: `Archived ${count} artifact(s) to HDD Vault.${warns.length ? ` Warnings: ${warns[0]}` : ''}`,
                });
                await refreshAll({ tab: 'artifacts' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onRestoreRecord={async (recordId) => {
              setBusy(true);
              try {
                await callAppTool('app_scan_artifacts', {
                  action: 'restore',
                  recordId,
                });
                setToast({ kind: 'success', text: 'Artifact restored from Skill Vault.' });
                await refreshAll({ tab: 'artifacts' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onOpenFile={(filePath) => handleOpenFile(filePath)}
            onScanScoped={loadScopedArtifacts}
          />
        )}
        {activeTab === 'trees' && (
          <FolderTreesTab
            overview={payload.overview}
            projects={payload.projects}
            conversations={payload.conversations}
            busy={busy}
            initialScopeKind={navFilter.treeScopeKind}
            initialTargetId={navFilter.treeTargetId}
            initialFolderPath={navFilter.treeFolderPath}
            onInspectTree={async (params) => {
              const res = await callAppTool<{ tree?: FolderTreeResult }>(
                'inspect_folder_tree',
                params,
              );
              if (!res?.tree) throw new Error('Empty folder tree result.');
              return res.tree;
            }}
            onOpenFile={(filePath) => handleOpenFile(filePath)}
            onNotify={(kind, text) => setToast({ kind, text })}
          />
        )}
        {activeTab === 'tokens' && (
          <TokensTab
            tokenOverview={payload.tokenOverview}
            projects={payload.projects}
            config={payload.overview.config}
            busy={busy}
            onRescan={async (workspacePath) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ tokenOverview?: TokenMetricsOverview }>(
                  'get_token_metrics',
                  { workspacePath, forceRescan: true },
                );
                if (res?.tokenOverview) {
                  setPayload((prev) =>
                    prev ? { ...prev, tokenOverview: res.tokenOverview } : prev,
                  );
                }
                setToast({
                  kind: 'success',
                  text: `Rescanned ${res?.tokenOverview?.conversations.length ?? 0} conversation DB(s) (${res?.tokenOverview?.scanDurationMs ?? 0}ms).`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onChangeWorkspaceScope={async (workspacePath) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ tokenOverview?: TokenMetricsOverview }>(
                  'get_token_metrics',
                  { workspacePath, forceRescan: false },
                );
                if (res?.tokenOverview) {
                  setPayload((prev) =>
                    prev ? { ...prev, tokenOverview: res.tokenOverview } : prev,
                  );
                }
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onTogglePlugin={async (pluginId, enabled, workspacePath) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ tokenOverview?: TokenMetricsOverview }>(
                  'toggle_plugin_enabled',
                  { pluginId, enabled, workspacePath },
                );
                if (res?.tokenOverview) {
                  setPayload((prev) =>
                    prev ? { ...prev, tokenOverview: res.tokenOverview } : prev,
                  );
                }
                setToast({
                  kind: 'success',
                  text: `Plugin "${pluginId}" ${enabled ? 'enabled' : 'disabled'} in config.json (backup created).`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onExport={async (format, workspacePath) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  format?: string;
                  content?: string;
                  savedPath?: string | null;
                }>('export_token_metrics', { format, workspacePath, saveToVault: true });
                if (res?.content) {
                  const blob = new Blob([res.content], {
                    type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `token-metrics.${format}`;
                  a.click();
                  URL.revokeObjectURL(url);
                }
                setToast({
                  kind: 'success',
                  text: res?.savedPath
                    ? `Exported ${format.toUpperCase()} report & saved to ${res.savedPath}`
                    : `Downloaded ${format.toUpperCase()} token report.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onSyncOnlinePricing={async (workspacePath) => {
              setBusy(true);
              try {
                const res = await callAppTool<{
                  syncResult?: { synced?: boolean; source?: string; rates?: unknown[]; error?: string };
                  tokenOverview?: TokenMetricsOverview;
                  config?: OpenManagerPayload['overview']['config'];
                }>('sync_model_pricing', { force: true, workspacePath });
                setPayload((prev) =>
                  prev
                    ? {
                        ...prev,
                        ...(res?.tokenOverview ? { tokenOverview: res.tokenOverview } : {}),
                        ...(res?.config
                          ? { overview: { ...prev.overview, config: res.config } }
                          : {}),
                      }
                    : prev,
                );
                setToast({
                  kind: res?.syncResult?.synced ? 'success' : 'warning',
                  text: res?.syncResult?.synced
                    ? `Synced ${res.syncResult.rates?.length ?? 0} live model pricing rates from ${res.syncResult.source}.`
                    : `Live pricing sync unavailable (${res?.syncResult?.error || 'offline'}); using ${res?.syncResult?.source || 'verified fallback'} rates.`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onSavePricingAndBudgets={async (patch) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_config', { action: 'save', ...patch });
                setToast({ kind: 'success', text: 'Token budgets & pricing rates saved.' });
                await refreshAll({ tab: 'tokens' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                setBusy(false);
              }
            }}
            onJumpToProject={(projectId) => handleNavigate('projects', { projectId })}
            onJumpToConversation={(projectId, conversationId) =>
              handleNavigate('projects', { projectId, conversationId })
            }
            onJumpToTree={(scopeKind, targetId) =>
              handleNavigate('trees', { treeScopeKind: scopeKind, treeTargetId: targetId })
            }
            onOpenFile={(filePath) => handleOpenFile(filePath)}
          />
        )}
        {activeTab === 'scheduled' && (
          <ScheduledTab
            tasks={payload.scheduledTasks ?? []}
            projects={payload.projects}
            conversations={payload.conversations}
            busy={busy}
            initialSidecarId={navFilter.scheduledSidecarId}
            onSaveTask={async (input: UpdateScheduledTaskInput) => {
              setBusy(true);
              try {
                await callAppTool('update_scheduled_task', input as unknown as Record<string, unknown>);
                setToast({
                  kind: 'success',
                  text: `Saved schedule configuration for "${input.displayName || input.sidecarId}".`,
                });
                await refreshAll({ tab: 'scheduled' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
                throw err;
              } finally {
                setBusy(false);
              }
            }}
            onJumpToProject={(projectId) => handleNavigate('projects', { projectId })}
            onJumpToConversation={(projectId, conversationId) =>
              handleNavigate('projects', { projectId, conversationId })
            }
            onRefresh={async () => {
              await refreshAll({ tab: 'scheduled' });
            }}
          />
        )}
        {activeTab === 'config' && (
          <ConfigTab
            overview={payload.overview}
            busy={busy}
            canSendMessage={canSendMessage}
            viewMode={viewMode}
            crtFx={crtFx}
            scrollerFont={scrollerFont}
            musicState={musicState}
            musicVolume={musicVolume}
            repeatMode={repeatMode}
            trackName={activeTrack.shortName}
            trackIndex={trackIndex}
            trackCount={AMIGA_TRACKS.length}
            musicOrder={musicPos.order}
            musicTotalOrders={musicPos.totalOrders}
            onChangeViewMode={updateViewMode}
            onToggleCrtFx={toggleCrtFx}
            onChangeScrollerFont={updateScrollerFont}
            onToggleMusic={() => void toggleMusic()}
            onSeekOrder={seekOrder}
            onCycleRepeat={cycleRepeat}
            onCycleTrack={() => void cycleTrack()}
            onChangeMusicVolume={handleVolumeChange}
            onOpenLink={(url) => void openExternalUrl(app, url)}
            onSaveConfig={async (patch) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_config', {
                  action: 'save',
                  ...patch,
                });
                setToast({ kind: 'success', text: 'Configuration saved.' });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'config' });
              }
            }}
            onResetPreset={async (preset) => {
              setBusy(true);
              try {
                await callAppTool('app_manage_config', {
                  action: preset === 'generic' ? 'reset_generic' : 'reset_autodetect',
                });
                setToast({
                  kind: 'success',
                  text:
                    preset === 'generic'
                      ? 'Applied generic portable directory defaults.'
                      : 'Applied auto-detected machine directory defaults.',
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'config' });
              }
            }}
            onEnsureDir={async (dirPath) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ createdPath?: string }>('app_manage_config', {
                  action: 'ensure_dir',
                  ensureDirPath: dirPath,
                });
                setToast({
                  kind: 'success',
                  text: `Directory ready: ${res?.createdPath || dirPath}`,
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'config' });
              }
            }}
            onSetLsSession={async (lsAddress, lsCsrfToken) => {
              setBusy(true);
              try {
                const res = await callAppTool<{ lsInfo?: { connected?: boolean; message?: string } }>(
                  'app_manage_config',
                  {
                    action: 'set_ls_session',
                    lsAddress,
                    lsCsrfToken,
                  },
                );
                setToast({
                  kind: res?.lsInfo?.connected ? 'success' : 'info',
                  text: res?.lsInfo?.message || 'Session LS override updated.',
                });
              } catch (err) {
                setToast({ kind: 'danger', text: (err as Error).message });
              } finally {
                await refreshAll({ tab: 'config' });
              }
            }}
          />
        )}
    </>
  );

  const cleanModalEl = showCleanGarbage && payload.overview.garbageReport && (
    <CleanGarbageModal
      report={payload.overview.garbageReport}
      lsConnected={payload.overview.lsConnected}
      busy={busy}
      onClose={() => setShowCleanGarbage(false)}
      onClean={async (opts) => {
        setBusy(true);
        try {
          const res = await callAppTool<CleanGarbageResult>('clean_garbage', {
            dryRun: false,
            ...opts,
          });
          const parts: string[] = [];
          if (res?.removedGhostIds?.length) parts.push(`${res.removedGhostIds.length} ghosts`);
          if (res?.protoCacheEntriesRemoved) parts.push(`${res.protoCacheEntriesRemoved} proto entries`);
          if (res?.removedLocks) parts.push(`${res.removedLocks} dead locks`);
          if (res?.removedBackups) parts.push(`${res.removedBackups} stale backups`);
          if (res?.removedOrphans?.length) parts.push(`${res.removedOrphans.length} orphan folders`);
          setShowCleanGarbage(false);
          setToast({
            kind: 'success',
            text:
              parts.length > 0
                ? `Cleaned ${parts.join(', ')}.`
                : 'No matching garbage items required cleanup.',
          });
          await refreshAll();
        } catch (err) {
          setToast({ kind: 'danger', text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    />
  );

  const filePreviewModalEl = filePreview && (
    <FilePreviewModal
      preview={filePreview}
      onClose={() => setFilePreview(null)}
      onOpenExternal={async (filePath, action) => {
        try {
          await callAppTool('open_local_file', { path: filePath, action });
          setToast({
            kind: 'success',
            text: `${action === 'reveal' ? 'Revealed in Explorer' : 'Opened'}: ${filePath}`,
          });
        } catch (err) {
          setToast({ kind: 'danger', text: (err as Error).message });
        }
      }}
    />
  );

  if (viewMode === 'amiga') {
    const activeLabel =
      activeTab === 'projects' && navFilter.projectId === 'ALL'
        ? 'ALL CONVERSATIONS'
        : activeTab === 'trees'
          ? 'FOLDER TREES'
          : activeTab === 'tokens'
            ? 'TOKENS & METRICS'
            : activeTab === 'scheduled'
              ? 'SCHEDULED TASKS'
              : activeTab.toUpperCase();

    return (
      <div className="app-shell theme-amiga amiga-shell">
        {crtFx && <div className="amiga-crt" />}
        <div className="amiga-grid">
          <AmigaMenuRail
            activeTab={activeTab}
            allConversationsSelected={navFilter.projectId === 'ALL'}
            projectCount={payload.overview.projectCount}
            scheduledCount={payload.scheduledTasks?.length ?? 0}
            garbageCount={garbageCount}
            crtFx={crtFx}
            musicState={musicState}
            musicVolume={musicVolume}
            repeatMode={repeatMode}
            trackName={activeTrack.shortName}
            cassetteLabel={activeTrack.cassetteLabel}
            trackFormat={activeTrack.format}
            trackIndex={trackIndex}
            trackCount={AMIGA_TRACKS.length}
            musicOrder={musicPos.order}
            musicTotalOrders={musicPos.totalOrders}
            channelLevels={vuLevels}
            onChangeVolume={handleVolumeChange}
            onSeekOrder={seekOrder}
            onCycleRepeat={cycleRepeat}
            onCycleTrack={() => void cycleTrack()}
            lsConnected={payload.overview.lsConnected}
            vaultRoot={payload.overview.config.vaultRoot}
            busy={busy}
            onSelect={handleAmigaSelect}
          />
          <div className="amiga-right">
            <AmigaHeroBanner
              activeLabel={activeLabel}
              showFullHero={activeTab === 'dashboard'}
              conversationCount={payload.overview.conversationCount}
              trackedBytes={payload.overview.totalGeminiTrackedBytes}
              garbageCount={garbageCount}
              scrollerFont={scrollerFont}
              onChangeScrollerFont={updateScrollerFont}
            />
            <main className="amiga-panel amiga-workspace">{mainBody}</main>
          </div>
        </div>
        <footer className="amiga-footer">
          <span><kbd className="amiga-kbd">UP/DN</kbd> NAVIGATE</span>
          <span><kbd className="amiga-kbd">G</kbd> CLEAN GARBAGE</span>
          <span><kbd className="amiga-kbd">C</kbd> CRT FX</span>
          <span><kbd className="amiga-kbd">M</kbd> XM</span>
          <span><kbd className="amiga-kbd">[ / ]</kbd> REW/FF</span>
          <span><kbd className="amiga-kbd">R</kbd> RPT</span>
          <span><kbd className="amiga-kbd">F5</kbd> SYNC</span>
          <span><kbd className="amiga-kbd">V</kbd> ORIGINAL VIEW</span>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            style={{ marginLeft: 'auto', color: '#fde68a', textDecoration: 'underline' }}
            onClick={(e) => {
              e.preventDefault();
              void openExternalUrl(app, GITHUB_URL);
            }}
          >
            {GITHUB_URL}
          </a>
        </footer>
        {cleanModalEl}
        {filePreviewModalEl}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <AppLogoIcon size={22} />
          <div>
            <div>Conversation Manager</div>
            <div className="brand-sub mono">{payload.overview.config.vaultRoot}</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button
            className={`nav-tab ${activeTab === 'dashboard' ? 'active' : ''}`}
            onClick={() => setActiveTab('dashboard')}
          >
            <LayoutDashboard size={14} /> Dashboard
          </button>
          <button
            className={`nav-tab ${activeTab === 'projects' ? 'active' : ''}`}
            onClick={() => setActiveTab('projects')}
          >
            <FolderKanban size={14} /> Projects
          </button>
          <button
            className={`nav-tab ${activeTab === 'tokens' ? 'active' : ''}`}
            onClick={() => setActiveTab('tokens')}
          >
            <Coins size={14} /> Tokens
          </button>
          <button
            className={`nav-tab ${activeTab === 'scheduled' ? 'active' : ''}`}
            onClick={() => setActiveTab('scheduled')}
          >
            <Clock size={14} /> Scheduled ({payload.scheduledTasks?.length ?? 0})
          </button>
          <button
            className={`nav-tab ${activeTab === 'vault' ? 'active' : ''}`}
            onClick={() => setActiveTab('vault')}
          >
            <HardDrive size={14} /> Skill Vault
          </button>
          <button
            className={`nav-tab ${activeTab === 'artifacts' ? 'active' : ''}`}
            onClick={() => setActiveTab('artifacts')}
          >
            <Archive size={14} /> Artifacts
          </button>
          <button
            className={`nav-tab ${activeTab === 'trees' ? 'active' : ''}`}
            onClick={() => setActiveTab('trees')}
          >
            <FolderTree size={14} /> Folder Trees
          </button>
          <button
            className={`nav-tab ${activeTab === 'config' ? 'active' : ''}`}
            onClick={() => setActiveTab('config')}
          >
            <Settings size={14} /> Config
          </button>
        </nav>

        <div className="topbar-actions">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn sm"
            onClick={(e) => {
              e.preventDefault();
              void openExternalUrl(app, GITHUB_URL);
            }}
          >
            GitHub
          </a>
          <button className="btn sm" onClick={() => seekOrder(-1)} title="Rewind pattern ([)">
            &laquo;
          </button>
          <button
            className={`btn sm ${musicState === 'playing' ? 'primary' : ''}`}
            onClick={() => void toggleMusic()}
            title="Toggle imploder.xm chiptune (M)"
          >
            XM: {musicState === 'playing' ? 'ON' : 'OFF'}
          </button>
          <button className="btn sm" onClick={() => seekOrder(1)} title="Fast forward pattern (])">
            &raquo;
          </button>
          <button className="btn sm" onClick={cycleRepeat} title="Cycle repeat SONG/PATTERN/OFF (R)">
            RPT:{repeatMode === 'song' ? 'SNG' : repeatMode === 'pattern' ? 'PAT' : 'OFF'}
          </button>
          <button className="btn sm primary" onClick={() => updateViewMode('amiga')}>
            Amiga Edition
          </button>
          <button className="btn sm" disabled={busy} onClick={() => refreshAll()}>
            <RefreshCw size={12} /> {busy ? 'Syncing...' : 'Refresh'}
          </button>
        </div>
      </header>

      <main className="main-content">{mainBody}</main>
      {cleanModalEl}
      {filePreviewModalEl}
    </div>
  );
};
