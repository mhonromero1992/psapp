import React, {useEffect, useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {useTheme} from 'styled-components/native';
import {errorMessage, isApiError, memberApi} from '../../api';
import {Button, Card, Icon, OtpInput, Screen, Txt} from '../../components/ui';
import {useT} from '../../lib/i18n';
import {useIsServer} from '../../store/hooks';
import {SAMPLE_OTP} from '../../store/session';
import {toast} from '../../store/ui';
import {HelpLink} from '../shared/Help';
import {codeNote} from '../shared/text';

/** One-time code by SMS. No pressure: a new code can be sent after the wait the server sets (30 seconds). */
export default function Verify() {
  const t = useT();
  const {colors} = useTheme();
  const server = useIsServer();
  const [challenge, setChallenge] = useState(() => memberApi.pendingChallenge());
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [wait, setWait] = useState(() => memberApi.pendingChallenge()?.resendAfter ?? 30);
  const masked = challenge?.maskedMobile ?? '0917 ••• 1196';
  // The code to type, shown with sample data and by demo servers (never by PSMBFI's own servers).
  const shownCode = server ? challenge?.devCode : SAMPLE_OTP;

  useEffect(() => {
    if (wait <= 0) {return;}
    const id = setTimeout(() => setWait(w => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const verify = async () => {
    if (code.length !== 6) {return setError(t('Enter all 6 numbers of the code.', 'Ilagay ang lahat ng 6 na numero ng code.'));}
    setError(null);
    setBusy(true);
    try {
      await memberApi.verifySignIn(code);
    } catch (e) {
      const c = isApiError(e) ? e.code : null;
      if (c === 'otp_invalid' || c === 'otp_expired' || c === 'challenge_not_found') {setError(errorMessage(e, t));}
      else {toast(errorMessage(e, t), 'bad');}
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true);
    try {
      const ch = await memberApi.resendCode();
      setChallenge(ch);
      setWait(ch.resendAfter);
      setError(null);
      toast(t('New code sent', 'Bagong code naipadala'), 'info', server ? codeNote(ch, t) : t(`Sample code for this demo: ${SAMPLE_OTP}`, `Sample code para sa demo: ${SAMPLE_OTP}`));
    } catch (e) {
      toast(errorMessage(e, t), 'bad');
    } finally {
      setResending(false);
    }
  };

  return (
    <Screen helpTopic="Signing in or my PIN">
      <View style={[styles.disc, {backgroundColor: colors.primarySoft}]}>
        <Icon name="chat" size={36} weight="duotone" color={colors.primaryText} />
      </View>
      <View style={styles.head}>
        <Txt variant="display" accessibilityRole="header">
          {t('Enter the code we sent', 'Ilagay ang code na ipinadala namin')}
        </Txt>
        <Txt variant="body" color="soft">
          {t(`We sent a 6-number code by SMS to ${masked}.`, `Nagpadala kami ng 6-numerong code sa SMS sa ${masked}.`)}
        </Txt>
      </View>
      <OtpInput
        value={code}
        onChange={v => {
          setCode(v);
          setError(null);
        }}
        error={!!error}
      />
      {error ? (
        <Txt variant="smallStrong" color="bad" style={styles.err} accessibilityRole="alert">
          {error}
        </Txt>
      ) : null}
      <View style={styles.actions}>
        <Button title={t('Confirm and sign in', 'Kumpirmahin at mag-sign in')} icon="shield" busy={busy} onPress={verify} testID="verify-confirm" />
        <Button
          title={wait > 0 ? t(`Send a new code in ${wait} seconds`, `Magpadala ng bagong code sa loob ng ${wait} segundo`) : t('Send me a new code', 'Padalhan ako ng bagong code')}
          variant="ghost"
          disabled={wait > 0}
          busy={resending}
          onPress={resend}
        />
      </View>
      {shownCode ? (
        <Card tone="inset" style={[styles.sample, {backgroundColor: colors.tones.warn.bg}]}>
          <Txt variant="body">
            {server ? t('Code from the demo server:', 'Code mula sa demo server:') : t('Sample code for this demo:', 'Sample code para sa demo:')} <Txt variant="bodyStrong">{shownCode}</Txt>
          </Txt>
        </Card>
      ) : null}
      <HelpLink topic="Signing in or my PIN" />
    </Screen>
  );
}

const styles = StyleSheet.create({
  disc: {width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center', marginTop: 8},
  head: {gap: 8, marginTop: 16, marginBottom: 24},
  err: {marginTop: 10},
  actions: {gap: 10, marginTop: 22},
  sample: {marginTop: 16, marginBottom: 8},
});
