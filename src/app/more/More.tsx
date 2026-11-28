import {useNavigation} from '@react-navigation/native';
import type {StackNavigationProp} from '@react-navigation/stack';
import React, {useState} from 'react';
import {StyleSheet, View} from 'react-native';
import {useTheme} from 'styled-components/native';
import {errorMessage, memberApi} from '../../api';
import type {HealthReport} from '../../api/contract';
import {Button, Card, Divider, Icon, LangToggle, ListRow, RadioCards, Screen, SectionHead, SwitchRow, TextField, TextSizeControl, ThemeChoice, Txt, type IconName} from '../../components/ui';
import {useT} from '../../lib/i18n';
import type {RootStackParamList} from '../../navigations/types';
import {usePrefs, type DataSource} from '../../store/prefs';
import {toast} from '../../store/ui';
import {HelpLink} from '../shared/Help';

type Dest = 'Payouts' | 'Assist' | 'Branches' | 'Profile' | 'Notifications';

/** Everything that is not a tab, then how the app looks for you, demo tools, then sign out. */
export default function More() {
  const t = useT();
  const {colors} = useTheme();
  const nav = useNavigation<StackNavigationProp<RootStackParamList>>();
  const presenter = usePrefs(s => s.presenter);
  const setPresenter = usePrefs(s => s.setPresenter);
  const server = usePrefs(s => s.dataSource) === 'server';
  const serverUrl = usePrefs(s => s.serverUrl);
  const items: {to: Dest; icon: IconName; en: string; fil: string; sub: [string, string]}[] = [
    {to: 'Payouts', icon: 'payouts', en: 'Payouts', fil: 'Payouts', sub: ['Where we send your money', 'Kung saan namin ipinapadala ang pera']},
    {to: 'Assist', icon: 'assist', en: 'Legal & Travel Assistance', fil: 'Legal at Travel Assistance', sub: ['Ask for legal or travel help', 'Humingi ng tulong legal o travel']},
    {to: 'Branches', icon: 'branches', en: 'Branches', fil: 'Mga sangay', sub: ['Offices near you and their hours', 'Mga opisina at oras nila']},
    {to: 'Profile', icon: 'profile', en: 'My profile', fil: 'Aking profile', sub: ['Membership card, details, PIN', 'Membership card, detalye, PIN']},
    {to: 'Notifications', icon: 'bell', en: 'Notifications', fil: 'Mga abiso', sub: ['Updates on your requests', 'Mga update sa iyong mga request']},
  ];
  return (
    <Screen bar="tabs" tabs title={t('More', 'Iba pa')}>
      <Card pad={0}>
        {items.map((it, i) => (
          <View key={it.to}>
            {i > 0 && <Divider />}
            <ListRow title={t(it.en, it.fil)} subtitle={t(it.sub[0], it.sub[1])} icon={it.icon} onPress={() => nav.navigate(it.to)} />
          </View>
        ))}
      </Card>

      <View style={styles.section}>
        <SectionHead title={t('How the app looks', 'Itsura ng app')} />
        <Card style={styles.gap}>
          <Txt variant="bodyStrong">{t('Text size', 'Laki ng letra')}</Txt>
          <TextSizeControl />
          <Divider />
          <View style={styles.row}>
            <Txt variant="bodyStrong">{t('Language', 'Wika')}</Txt>
            <LangToggle />
          </View>
          <Divider />
          <Txt variant="bodyStrong">{t('Screen', 'Screen')}</Txt>
          <ThemeChoice />
        </Card>
      </View>

      <View style={styles.section}>
        <SectionHead title={t('For demos', 'Para sa demo')} />
        <Card style={styles.gapSm}>
          <SwitchRow value={presenter} onChange={setPresenter} icon="presenter" label={t('Presenter tools', 'Presenter tools')} description={t('Move a loan or claim to its next step, as PSMBFI would.', 'Ilipat ang loan o claim sa susunod na hakbang, gaya ng gagawin ng PSMBFI.')} />
          <View style={[styles.note, {backgroundColor: colors.tones.warn.bg}]}>
            <Txt variant="small" color="warn">
              {server
                ? t(`Records come from the PS-ACCESS server at ${serverUrl}.`, `Galing ang records sa PS-ACCESS server sa ${serverUrl}.`)
                : t('This prototype runs on sample data. No real member records are used.', 'Ang prototype na ito ay gumagamit ng sample data. Walang totoong record ng miyembro.')}
            </Txt>
          </View>
        </Card>
        <DataSourceCard />
      </View>

      <View style={styles.section}>
        <HelpLink topic="Something else" />
        <Button title={t('Sign out', 'Mag-sign out')} icon="signOut" variant="quiet" onPress={() => memberApi.signOut()} />
      </View>
    </Screen>
  );
}

type Check = {ok: true; report: HealthReport} | {ok: false; message: string};

/**
 * Where the records come from: the sample data on this phone, or a PS-ACCESS server (the address,
 * a connection check, then "Use this data source", which signs out so the two never mix).
 */
function DataSourceCard() {
  const t = useT();
  const {colors} = useTheme();
  const current = usePrefs(s => s.dataSource);
  const currentUrl = usePrefs(s => s.serverUrl);
  const [source, setSource] = useState<DataSource>(current);
  const [url, setUrl] = useState(currentUrl);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [switching, setSwitching] = useState(false);

  const address = url.trim().replace(/\/+$/, '');
  const addressOk = /^https?:\/\/[^\s/]+(\/\S*)?$/i.test(address);
  const changed = source !== current || (source === 'server' && address !== currentUrl);
  const addressProblem = t('Write the whole address, starting with http:// or https://.', 'Isulat ang buong address, simula sa http:// o https://.');

  const checkConnection = async () => {
    if (!addressOk) {
      setUrlError(addressProblem);
      return;
    }
    setUrlError(null);
    setCheck(null);
    setChecking(true);
    try {
      setCheck({ok: true, report: await memberApi.checkServer(address)});
    } catch (e) {
      setCheck({ok: false, message: errorMessage(e, t)});
    } finally {
      setChecking(false);
    }
  };

  const apply = async () => {
    if (source === 'server' && !addressOk) {
      setUrlError(addressProblem);
      return;
    }
    setSwitching(true);
    try {
      // Signs out: the app goes back to the welcome screen.
      await memberApi.switchDataSource(source, source === 'server' ? address : undefined);
      toast(source === 'server' ? t('Now using the PS-ACCESS server', 'Gamit na ang PS-ACCESS server') : t('Now using sample data', 'Gamit na ang sample data'), 'ok', t('Sign in again to continue.', 'Mag-sign in muli para magpatuloy.'));
    } finally {
      setSwitching(false);
    }
  };

  const inUse = t('In use', 'Gamit ngayon');
  const report = check?.ok ? check.report : null;
  return (
    <Card style={styles.gap}>
      <View style={styles.gapXs}>
        <Txt variant="heading" accessibilityRole="header">
          {t('Data source', 'Pinagmumulan ng data')}
        </Txt>
        <Txt variant="small" color="soft">
          {t('Where the records in this app come from.', 'Kung saan galing ang mga record sa app na ito.')}
        </Txt>
      </View>
      <RadioCards
        label={t('Data source', 'Pinagmumulan ng data')}
        value={source}
        onChange={v => {
          setSource(v);
          setCheck(null);
          setUrlError(null);
        }}
        options={[
          {value: 'sample', label: t('Sample data on this phone', 'Sample data sa phone na ito'), description: t('Made-up records for demos. Nothing leaves the phone.', 'Gawa-gawang records para sa demo. Walang lumalabas sa phone.'), aside: current === 'sample' ? inUse : undefined},
          {value: 'server', label: t('PS-ACCESS server', 'PS-ACCESS server'), description: t("Records from the PS-ACCESS server, which reads PSMBFI's systems.", 'Records mula sa PS-ACCESS server, na kumukuha sa mga system ng PSMBFI.'), aside: current === 'server' ? inUse : undefined},
        ]}
      />
      {source === 'server' ? (
        <>
          <TextField
            label={t('Server address', 'Address ng server')}
            hint={t('The computer that runs the PS-ACCESS server, for example http://192.168.1.20:4000.', 'Ang computer na nagpapatakbo ng PS-ACCESS server, halimbawa http://192.168.1.20:4000.')}
            value={url}
            onChangeText={v => {
              setUrl(v);
              setUrlError(null);
              setCheck(null);
            }}
            error={urlError}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            testID="data-source-url"
          />
          <Button title={t('Check connection', 'Suriin ang koneksyon')} icon="globe" variant="secondary" busy={checking} onPress={checkConnection} testID="data-source-check" />
          {report ? (
            <View style={[styles.result, {backgroundColor: colors.tones[report.core.reachable ? 'ok' : 'warn'].bg}]} accessibilityLiveRegion="polite">
              <Icon name={report.core.reachable ? 'checkCircle' : 'warning'} size={22} weight="fill" color={colors.tones[report.core.reachable ? 'ok' : 'warn'].text} />
              <View style={styles.flex}>
                <Txt variant="bodyStrong">{t('Connected', 'Nakakonekta')}</Txt>
                <Txt variant="body">
                  {report.core.mode === 'mock'
                    ? t("Records come from the demo server's sample records.", 'Galing ang records sa sample records ng demo server.')
                    : t("Records come from PSMBFI's systems.", 'Galing ang records sa mga system ng PSMBFI.')}
                </Txt>
                <Txt variant="body">
                  {report.core.reachable
                    ? t("PSMBFI's systems answered.", 'Sumagot ang mga system ng PSMBFI.')
                    : t("PSMBFI's systems did not answer. Members see their last records until they are back.", 'Hindi sumagot ang mga system ng PSMBFI. Makikita ng miyembro ang huling records hanggang bumalik ang mga ito.')}
                </Txt>
                <Txt variant="small" color="soft">
                  {t(`Server version ${report.version}`, `Bersyon ng server: ${report.version}`)}
                </Txt>
              </View>
            </View>
          ) : check && !check.ok ? (
            <View style={[styles.result, {backgroundColor: colors.tones.bad.bg}]} accessibilityRole="alert">
              <Icon name="warning" size={22} weight="fill" color={colors.tones.bad.text} />
              <View style={styles.flex}>
                <Txt variant="bodyStrong">{t('Not connected', 'Hindi nakakonekta')}</Txt>
                <Txt variant="body">{check.message}</Txt>
              </View>
            </View>
          ) : null}
        </>
      ) : null}
      <Txt variant="body" color="soft">
        {t('Changing the data source signs you out. Then sign in again.', 'Masa-sign out ka kapag pinalitan ang pinagmumulan ng data. Pagkatapos, mag-sign in muli.')}
      </Txt>
      <Button title={t('Use this data source', 'Gamitin ang pinagmumulang ito')} icon="check" busy={switching} disabled={!changed} onPress={apply} testID="data-source-use" />
    </Card>
  );
}

const styles = StyleSheet.create({
  section: {marginTop: 26, gap: 10},
  gap: {gap: 14},
  gapSm: {gap: 8},
  gapXs: {gap: 2},
  flex: {flex: 1, gap: 2},
  row: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12},
  note: {borderRadius: 12, padding: 12},
  result: {flexDirection: 'row', alignItems: 'flex-start', gap: 12, borderRadius: 14, padding: 14},
});
