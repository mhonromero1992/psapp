/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import {usePrefs} from '../src/store/prefs';
import {demoUser, useSession} from '../src/store/session';

jest.useFakeTimers();

/** All the text a rendered tree shows, joined, to look for words a member would see. */
function textOf(node: ReactTestRenderer.ReactTestRendererJSON | ReactTestRenderer.ReactTestRendererJSON[] | null): string {
  if (!node) {return '';}
  if (Array.isArray(node)) {return node.map(textOf).join(' ');}
  return (node.children ?? []).map(c => (typeof c === 'string' ? c : textOf(c))).join(' ');
}

test('opens on the welcome screen with sign-in and enrolment', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  // Stored data is read first (AsyncStorage mock), then the first screen appears.
  await ReactTestRenderer.act(async () => {
    jest.runOnlyPendingTimers();
  });
  const text = textOf(tree!.toJSON());
  expect(text).toContain('Sign in');
  expect(text).toContain('enrol as a member');
  expect(text).toContain('Make the words bigger');
  await ReactTestRenderer.act(async () => {
    tree!.unmount();
    jest.runOnlyPendingTimers();
  });
});

test('with the server data source, the member area waits for the records and offers a way back', async () => {
  // Reopened while signed in (the refresh token is stored), on a server that cannot be reached.
  usePrefs.getState().setDataSource('server', 'http://ps-access.test:4000');
  useSession.getState().signIn(demoUser());
  useSession.getState().setRefreshToken('refresh-stored');
  (globalThis as unknown as {fetch: unknown}).fetch = jest.fn(async () => {
    throw new Error('Network request failed');
  });

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await ReactTestRenderer.act(async () => {
    jest.runOnlyPendingTimers();
  });
  const text = textOf(tree!.toJSON());
  expect(text).toContain("We couldn't load your records");
  expect(text).toContain('We could not reach PS-ACCESS');
  expect(text).toContain('http://ps-access.test:4000');
  expect(text).not.toContain('Rowena');

  // "Use sample data instead" signs out onto the sample data.
  const sampleButton = tree!.root.findAll(n => n.props.testID === 'records-use-sample' && typeof n.props.onPress === 'function')[0];
  await ReactTestRenderer.act(async () => {
    sampleButton.props.onPress();
    jest.runOnlyPendingTimers();
  });
  expect(usePrefs.getState().dataSource).toBe('sample');
  expect(useSession.getState().user).toBeNull();
  expect(textOf(tree!.toJSON())).toContain('enrol as a member');
  await ReactTestRenderer.act(async () => {
    tree!.unmount();
    jest.runOnlyPendingTimers();
  });
});
