import {createNavigationContainerRef, NavigationContainer} from '@react-navigation/native';
import {CardStyleInterpolators, createStackNavigator} from '@react-navigation/stack';
import React, {useEffect} from 'react';
import {ActivityIndicator, ScrollView, StatusBar, StyleSheet, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useTheme} from 'styled-components/native';
import {ApiError, errorMessage, memberApi} from '../api';
import type {ErrorCode} from '../api/http';
import {Button, Card, Icon, ToastHost, Txt} from '../components/ui';
import {navTheme} from '../config/theme';
import {useT} from '../lib/i18n';
import * as Screens from '../navigations';
import {routeForLink} from '../navigations/linking';
import {Tabs} from '../navigations/Tabs';
import type {RootStackParamList} from '../navigations/types';
import {useLive} from '../store/live';
import {DEFAULT_DATA_SOURCE, usePrefs} from '../store/prefs';
import {useSession} from '../store/session';
import {HelpLink, HelpSheet} from './shared/Help';
import {PresenterTools} from './shared/Presenter';

export const navigationRef = createNavigationContainerRef<RootStackParamList>();
const Stack = createStackNavigator<RootStackParamList>();

/** Open the screen a notification points at (the paths are shared with the web version). */
export function openLink(link: string | null | undefined) {
  if (!navigationRef.isReady()) {return;}
  const r = routeForLink(link);
  // The tabs live in the one Main route at the bottom of the stack: go back to it, never stack a second.
  (navigationRef.navigate as (name: string, params?: object, options?: {pop?: boolean}) => void)(r.name, r.params, r.name === 'Main' ? {pop: true} : undefined);
}

/**
 * Signed out: welcome, sign-in, code, enrolment. Signed in: the tabs and every detail screen.
 * With the server data source, the member's records arrive first (MemberDataGate).
 */
export default function RootLayout() {
  const {colors} = useTheme();
  const user = useSession(s => s.user);
  const server = usePrefs(s => s.dataSource) === 'server';
  const hasRecords = useLive(s => !!s.snapshot);
  const waiting = !!user && server && !hasRecords;
  return (
    <NavigationContainer ref={navigationRef} theme={navTheme(colors)}>
      <Stack.Navigator screenOptions={{headerShown: false, headerMode: 'float', cardStyleInterpolator: CardStyleInterpolators.forHorizontalIOS, cardStyle: {backgroundColor: colors.ground}}}>
        {waiting ? (
          <Stack.Screen name="Records" component={MemberDataGate} />
        ) : user ? (
          <>
            <Stack.Screen name="Main" component={Tabs} />
            <Stack.Screen name="LoanApply" component={Screens.LoanApply} />
            <Stack.Screen name="LoanDetail" component={Screens.LoanDetail} />
            <Stack.Screen name="ClaimNew" component={Screens.ClaimNew} />
            <Stack.Screen name="ClaimDetail" component={Screens.ClaimDetail} />
            <Stack.Screen name="Payouts" component={Screens.Payouts} />
            <Stack.Screen name="Assist" component={Screens.Assist} />
            <Stack.Screen name="Branches" component={Screens.Branches} />
            <Stack.Screen name="Profile" component={Screens.Profile} />
            <Stack.Screen name="Notifications" component={Screens.Notifications} />
          </>
        ) : (
          <>
            <Stack.Screen name="Welcome" component={Screens.Welcome} />
            <Stack.Screen name="SignIn" component={Screens.SignIn} />
            <Stack.Screen name="Verify" component={Screens.Verify} />
            <Stack.Screen name="Enrol" component={Screens.Enrol} />
          </>
        )}
      </Stack.Navigator>
      <HelpSheet />
      {user && !waiting ? <PresenterTools /> : null}
      <ToastHost />
    </NavigationContainer>
  );
}

/**
 * Server data source: the member area opens once the member's records have arrived, so no screen
 * ever shows someone else's (or sample) figures while loading. If they cannot be loaded: why, the
 * server's address, and three ways on. Sample data never waits here.
 */
function MemberDataGate() {
  const t = useT();
  const {colors} = useTheme();
  const serverUrl = usePrefs(s => s.serverUrl);
  const status = useLive(s => s.status);
  const errorCode = useLive(s => s.errorCode);

  // Opened with no load under way (the app was reopened while signed in): start one.
  useEffect(() => {
    if (status === 'idle') {memberApi.sync({force: true}).catch(() => undefined);}
  }, [status]);

  const retry = () => {
    memberApi.sync({force: true}).catch(() => undefined);
  };

  return (
    <SafeAreaView style={[styles.root, {backgroundColor: colors.ground}]}>
      <StatusBar barStyle={colors.scheme === 'dark' ? 'light-content' : 'dark-content'} backgroundColor={colors.ground} />
      <ScrollView contentContainerStyle={styles.body}>
        {status === 'error' ? (
          <Card pad={22} style={styles.card}>
            <View accessibilityRole="alert" style={styles.cardHead}>
              <View style={[styles.disc, {backgroundColor: colors.tones.bad.bg}]}>
                <Icon name="warning" size={34} color={colors.tones.bad.text} weight="duotone" />
              </View>
              <Txt variant="title" accessibilityRole="header" style={styles.center}>
                {t("We couldn't load your records", 'Hindi namin ma-load ang iyong records')}
              </Txt>
              <Txt variant="body" color="soft" style={styles.center}>
                {errorMessage(new ApiError(0, (errorCode ?? 'internal') as ErrorCode, ''), t)}
              </Txt>
              <Txt variant="small" color="soft" style={styles.center} selectable>
                {t('Server', 'Server')}: {serverUrl}
              </Txt>
            </View>
            <View style={styles.actions}>
              <Button title={t('Try again', 'Subukan muli')} icon="refresh" onPress={retry} testID="records-retry" />
              {DEFAULT_DATA_SOURCE === 'sample' ? <Button title={t('Use sample data instead', 'Gamitin ang sample data')} variant="quiet" onPress={() => memberApi.switchDataSource('sample')} testID="records-use-sample" /> : null}
              <Button title={t('Sign out', 'Mag-sign out')} icon="signOut" variant="ghost" onPress={() => memberApi.signOut()} />
            </View>
            <View style={styles.help}>
              <HelpLink topic="Signing in or my PIN" />
            </View>
          </Card>
        ) : (
          <View style={styles.waiting} accessible accessibilityRole="progressbar" accessibilityLabel={t('Getting your records', 'Kinukuha ang iyong records')} accessibilityLiveRegion="polite">
            <ActivityIndicator size="large" color={colors.primary} />
            <Txt variant="bodyStrong" color="soft" style={styles.center}>
              {t('Getting your records', 'Kinukuha ang iyong records')}
            </Txt>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1},
  body: {flexGrow: 1, justifyContent: 'center', padding: 18},
  card: {gap: 22},
  cardHead: {alignItems: 'center', gap: 10},
  disc: {width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', marginBottom: 4},
  center: {textAlign: 'center'},
  actions: {gap: 10},
  help: {alignItems: 'center'},
  waiting: {alignItems: 'center', gap: 16},
});
