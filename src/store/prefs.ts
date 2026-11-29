import {Platform} from 'react-native';
import {create} from 'zustand';
import {persist} from 'zustand/middleware';
import type {TextSize} from '../config/theme';
import {appStorage} from './storage';

export type Lang = 'en' | 'fil';
export type ThemePref = 'light' | 'dark' | 'system';

/**
 * Where member records come from.
 * - 'sample': generated sample data kept on this phone (demos, no server needed).
 * - 'server': the PS-ACCESS API server (server/), which reads PSMBFI's on-prem systems.
 * The phone app starts on sample data; More → Data source switches (and signs out).
 */
export type DataSource = 'sample' | 'server';

export const DEFAULT_DATA_SOURCE: DataSource = 'sample';
/** The developer's computer: the Android emulator reaches it at 10.0.2.2, the iOS simulator at localhost. */
export const DEFAULT_SERVER_URL = Platform.select({android: 'http://10.0.2.2:4000', default: 'http://localhost:4000'});

interface PrefsState {
  theme: ThemePref;
  lang: Lang;
  textSize: TextSize;
  /** Presenter tools: simulate PSMBFI processing during a demo. */
  presenter: boolean;
  dataSource: DataSource;
  /** The PS-ACCESS server's address, without a trailing slash. */
  serverUrl: string;
  setTheme: (t: ThemePref) => void;
  setLang: (l: Lang) => void;
  setTextSize: (t: TextSize) => void;
  setPresenter: (v: boolean) => void;
  setDataSource: (source: DataSource, serverUrl?: string) => void;
}

export const usePrefs = create<PrefsState>()(
  persist(
    set => ({
      theme: 'system',
      lang: 'en',
      textSize: 'standard',
      presenter: false,
      dataSource: DEFAULT_DATA_SOURCE,
      serverUrl: DEFAULT_SERVER_URL,
      setTheme: theme => set({theme}),
      setLang: lang => set({lang}),
      setTextSize: textSize => set({textSize}),
      setPresenter: presenter => set({presenter}),
      setDataSource: (dataSource, serverUrl) => set(s => ({dataSource, serverUrl: (serverUrl ?? s.serverUrl).trim().replace(/\/+$/, '')})),
    }),
    // The data source and server address were added without a version change: preferences stored
    // before them keep their choices and take the defaults above.
    {name: 'psaccess.prefs', version: 1, storage: appStorage},
  ),
);
