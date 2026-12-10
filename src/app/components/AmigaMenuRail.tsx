import React from 'react';
import type { TabId } from '../../shared/types';
import type { XmRepeatMode } from '../audio/xmParser';
import { AmigaCassetteDeck } from './AmigaCassetteDeck';

export type AmigaMenuAction =
  | 'dashboard'
  | 'all_conversations'
  | 'projects'
  | 'tokens'
  | 'scheduled'
  | 'vault'
  | 'artifacts'
  | 'trees'
  | 'clean_garbage'
  | 'config'
  | 'sync'
  | 'toggle_crt'
  | 'toggle_music'
  | 'switch_original';

export interface AmigaMenuItem {
  id: AmigaMenuAction;
  label: string;
  group: number;
}

interface AmigaMenuRailProps {
  activeTab: TabId;
  allConversationsSelected: boolean;
  projectCount: number;
  scheduledCount: number;
  garbageCount: number;
  crtFx: boolean;
  musicState?: 'playing' | 'blocked' | 'paused';
  musicVolume?: number;
  repeatMode?: XmRepeatMode;
  trackName?: string;
  cassetteLabel?: string;
  trackFormat?: string;
  trackIndex?: number;
  trackCount?: number;
  musicOrder?: number;
  musicTotalOrders?: number;
  channelLevels?: number[];
  onChangeVolume?: (vol: number) => void;
  onSeekOrder?: (delta: number) => void;
  onCycleRepeat?: () => void;
  onCycleTrack?: () => void;
  lsConnected: boolean;
  vaultRoot: string;
  busy: boolean;
  onSelect: (action: AmigaMenuAction) => void;
}

export const AMIGA_NAV_ORDER: AmigaMenuAction[] = [
  'dashboard',
  'all_conversations',
  'projects',
  'tokens',
  'scheduled',
  'vault',
  'artifacts',
  'trees',
  'clean_garbage',
  'config',
  'sync',
];

export const AmigaMenuRail: React.FC<AmigaMenuRailProps> = ({
  activeTab,
  allConversationsSelected,
  projectCount,
  scheduledCount,
  garbageCount,
  crtFx,
  musicState = 'paused',
  musicVolume = 0.65,
  repeatMode = 'song',
  trackName = 'DROP_PANIC.MOD',
  cassetteLabel = 'DROP THE PANIC.MOD',
  trackFormat = 'MOD',
  trackIndex = 0,
  trackCount = 2,
  musicOrder = 0,
  musicTotalOrders = 64,
  channelLevels = [],
  onChangeVolume,
  onSeekOrder,
  onCycleRepeat,
  onCycleTrack,
  lsConnected,
  vaultRoot,
  busy,
  onSelect,
}) => {
  const musicLabel =
    musicState === 'playing'
      ? `${trackFormat} Music: ON`
      : musicState === 'blocked'
        ? `${trackFormat} Music: PLAY`
        : `${trackFormat} Music: OFF`;

  const items: AmigaMenuItem[] = [
    { id: 'dashboard', label: 'Dashboard', group: 0 },
    { id: 'all_conversations', label: 'All Conversations', group: 1 },
    { id: 'projects', label: `Projects (${projectCount})`, group: 1 },
    { id: 'tokens', label: 'Tokens & Metrics', group: 1 },
    { id: 'scheduled', label: `Scheduled (${scheduledCount})`, group: 1 },
    { id: 'vault', label: 'Skill Vault', group: 1 },
    { id: 'artifacts', label: 'Artifacts', group: 1 },
    { id: 'trees', label: 'Folder Trees', group: 1 },
    { id: 'clean_garbage', label: `Clean Garbage (${garbageCount})`, group: 2 },
    { id: 'config', label: 'Config', group: 2 },
    { id: 'sync', label: busy ? 'Syncing...' : 'Sync All Now', group: 2 },
    { id: 'toggle_music', label: musicLabel, group: 3 },
    { id: 'toggle_crt', label: `CRT FX: ${crtFx ? 'ON' : 'OFF'}`, group: 3 },
    { id: 'switch_original', label: 'View: Original', group: 3 },
  ];

  const isSelected = (id: AmigaMenuAction): boolean => {
    if (id === 'dashboard') return activeTab === 'dashboard';
    if (id === 'all_conversations') return activeTab === 'projects' && allConversationsSelected;
    if (id === 'projects') return activeTab === 'projects' && !allConversationsSelected;
    if (id === 'tokens') return activeTab === 'tokens';
    if (id === 'scheduled') return activeTab === 'scheduled';
    if (id === 'vault') return activeTab === 'vault';
    if (id === 'artifacts') return activeTab === 'artifacts';
    if (id === 'trees') return activeTab === 'trees';
    if (id === 'config') return activeTab === 'config';
    return false;
  };

  let lastGroup = 0;

  return (
    <aside
      className="amiga-panel"
      style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}
    >
      <div>
        <div className="amiga-titlebar amiga-display">
          <span>ConversationMgr</span>
          <span style={{ fontSize: 11 }}>AMIGA</span>
        </div>
        <nav aria-label="Amiga Demo Launcher" style={{ padding: '6px 4px', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {items.map((item) => {
            const addGap = item.group !== lastGroup;
            lastGroup = item.group;
            const active = isSelected(item.id);
            return (
              <React.Fragment key={item.id}>
                {addGap && <div style={{ height: 8 }} />}
                <button
                  type="button"
                  disabled={item.id === 'sync' && busy}
                  className={`amiga-menu-btn ${active ? 'amiga-selected' : ''}`}
                  onClick={() => onSelect(item.id)}
                >
                  <span>{item.label}</span>
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      </div>

      <div
        className="amiga-display"
        style={{
          padding: '8px 10px',
          borderTop: '1px solid #14556b',
          fontSize: 11,
          color: '#5ad2f4',
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
        }}
      >
        <AmigaCassetteDeck
          musicState={musicState}
          musicVolume={musicVolume}
          repeatMode={repeatMode}
          trackName={trackName}
          cassetteLabel={cassetteLabel}
          trackIndex={trackIndex}
          trackCount={trackCount}
          order={musicOrder}
          totalOrders={musicTotalOrders}
          channelLevels={channelLevels}
          onTogglePlay={() => onSelect('toggle_music')}
          onSeekOrder={(delta) => onSeekOrder?.(delta)}
          onCycleRepeat={() => onCycleRepeat?.()}
          onCycleTrack={onCycleTrack}
          onChangeVolume={(vol) => onChangeVolume?.(vol)}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
          <span>MODE</span>
          <span style={{ color: lsConnected ? '#6ee7b7' : '#fde68a' }}>
            {lsConnected ? 'LS LIVE' : 'LOCAL SQLITE'}
          </span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
          <span>VAULT</span>
          <span className="truncate" style={{ color: '#7ce7ff', maxWidth: 132 }} title={vaultRoot}>
            {vaultRoot}
          </span>
        </div>
      </div>
    </aside>
  );
};
