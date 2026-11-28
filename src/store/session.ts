import {create} from 'zustand';
import {persist} from 'zustand/middleware';
import {appStorage} from './storage';

export interface SessionUser {
  id: string;
  name: string;
  title: string;
  /** The member ID. */
  scope: string;
}

/** Fingerprint sign-in registered with the PS-ACCESS server for this phone (data source "server"). */
export interface TrustedDevice {
  memberId: string;
  firstName: string;
  /** Kept behind the fingerprint prompt. Production: a Keystore / Secure Enclave key instead of a secret. */
  secret: string;
}

interface SessionState {
  user: SessionUser | null;
  /** Fingerprint sign-in turned on for a member on this phone (simulated, sample data). */
  biometric: Record<string, boolean>;
  /** The sample member's PIN (changeable in the demo). */
  pin: string;
  /** Server data source: the member whose fingerprint sign-in is registered on this phone. */
  device: TrustedDevice | null;
  /**
   * Server data source: the refresh token, so a member stays signed in when the app is closed (the
   * access token lives in memory only). Before go-live it moves to the Keychain / Android Keystore
   * (react-native-keychain), together with the fingerprint secret above.
   */
  refreshToken: string | null;
  /** Random per install, made on first use by the member service (api/index.ts). */
  deviceId: string | null;
  signIn: (u: SessionUser) => void;
  signOut: () => void;
  setBiometric: (id: string, on: boolean) => void;
  setPin: (pin: string) => void;
  setDevice: (d: TrustedDevice | null) => void;
  setRefreshToken: (token: string | null) => void;
  setDeviceId: (id: string) => void;
}

export const useSession = create<SessionState>()(
  persist(
    set => ({
      user: null,
      biometric: {'PSM-2012-004512': true},
      pin: '123456',
      device: null,
      refreshToken: null,
      deviceId: null,
      signIn: user => set({user}),
      signOut: () => set({user: null}),
      setBiometric: (id, on) => set(s => ({biometric: {...s.biometric, [id]: on}})),
      setPin: pin => set({pin}),
      setDevice: device => set({device}),
      setRefreshToken: refreshToken => set({refreshToken}),
      setDeviceId: deviceId => set({deviceId}),
    }),
    // `device`, `refreshToken` and `deviceId` were added without a version change: sessions stored
    // before them take the defaults (null).
    {name: 'psaccess.session', version: 1, storage: appStorage},
  ),
);

/** The sample member used for the demo. PIN and one-time code are shown on screen as sample values. */
export const DEMO_MEMBER = {
  id: 'PSM-2012-004512',
  name: 'Rowena D. Bautista',
  title: 'PMSg · Philippine National Police',
  scope: 'PSM-2012-004512',
  mobile: '0917 482 1196',
};
export const SAMPLE_OTP = '482913';

export function demoUser(): SessionUser {
  const {id, name, title, scope} = DEMO_MEMBER;
  return {id, name, title, scope};
}
