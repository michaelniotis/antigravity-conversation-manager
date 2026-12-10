import { DROP_THE_PANIC_MOD_BASE64 } from './dropThePanicTrack';
import { IMPLODER_XM_BASE64 } from './imploderTrack';
import { NOTHING_MOD_BASE64 } from './nothingTrack';

export interface AmigaTrackEntry {
  id: string;
  shortName: string;
  cassetteLabel: string;
  format: 'MOD' | 'XM';
  base64: string;
}

export const AMIGA_TRACKS: AmigaTrackEntry[] = [
  {
    id: 'drop-the-panic',
    shortName: 'DROP_PANIC.MOD',
    cassetteLabel: 'DROP THE PANIC.MOD',
    format: 'MOD',
    base64: DROP_THE_PANIC_MOD_BASE64,
  },
  {
    id: 'imploder',
    shortName: 'IMPLODER.XM',
    cassetteLabel: 'IMPLODER.XM C-60 AMIGA',
    format: 'XM',
    base64: IMPLODER_XM_BASE64,
  },
  {
    id: 'nothing',
    shortName: 'NOTHING.MOD',
    cassetteLabel: 'NOTHING.MOD (CRACKED!)',
    format: 'MOD',
    base64: NOTHING_MOD_BASE64,
  },
];
