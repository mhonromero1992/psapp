/**
 * The shared fetch client (src/api/http.ts, copied from the web version): token handling that
 * both apps rely on.
 */
import type {AuthTokens} from '../src/api/contract';
import {createHttp, type TokenStore} from '../src/api/http';

type Init = {method?: string; headers?: Record<string, string>; body?: string};

function setup(start: {access: string | null; refresh: string | null}, answer: (path: string, auth: string | undefined) => {status?: number; body: unknown}) {
  const calls: string[] = [];
  const state = {...start, lost: 0};
  const tokens: TokenStore = {
    access: () => state.access,
    refresh: () => state.refresh,
    set: (t: AuthTokens) => {
      state.access = t.accessToken;
      state.refresh = t.refreshToken;
    },
    clear: () => {
      state.access = null;
      state.refresh = null;
    },
  };
  const fetchImpl = (async (url: string, init: Init = {}) => {
    const path = String(url).replace('http://ps-access.test', '');
    const auth = init.headers?.Authorization;
    calls.push(`${init.method} ${path}${auth ? ` (${auth})` : ''}`);
    const {status = 200, body} = answer(path, auth);
    return {ok: status < 300, status, headers: {get: (n: string) => (n.toLowerCase() === 'content-type' ? 'application/json' : null)}, json: async () => body, text: async () => JSON.stringify(body)};
  }) as unknown as typeof fetch;
  const http = createHttp({baseUrl: () => 'http://ps-access.test', tokens, deviceId: () => 'dev-1', client: 'test', lang: () => 'en', onAuthLost: () => state.lost++, fetchImpl});
  return {http, calls, state};
}

const fresh = {accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 900, tokenType: 'Bearer'};

test('after a relaunch (only the refresh token is left) it gets a new access token first, without a 401', async () => {
  const {http, calls, state} = setup({access: null, refresh: 'refresh-1'}, path => (path === '/v1/auth/refresh' ? {body: fresh} : {body: {ok: true}}));
  await expect(http.get('/v1/me')).resolves.toEqual({ok: true});
  expect(calls).toEqual(['POST /v1/auth/refresh', 'GET /v1/me (Bearer access-2)']);
  expect(state.refresh).toBe('refresh-2');
});

test('sign-in calls never send or refresh a token', async () => {
  const {http, calls} = setup({access: null, refresh: 'refresh-1'}, () => ({body: {challengeId: 'c'}}));
  await http.post('/v1/auth/sign-in', {account: 'x'}, {anonymous: true});
  expect(calls).toEqual(['POST /v1/auth/sign-in']);
});

test('when the stored refresh token no longer works, the member is signed out once', async () => {
  const {http, calls, state} = setup({access: null, refresh: 'refresh-old'}, path => (path === '/v1/auth/refresh' ? {status: 401, body: {error: {code: 'refresh_invalid', message: 'no'}}} : {status: 401, body: {error: {code: 'unauthenticated', message: 'no'}}}));
  await expect(http.get('/v1/me')).rejects.toMatchObject({code: 'unauthenticated'});
  expect(state.lost).toBe(1);
  expect(state.refresh).toBeNull();
  expect(calls[0]).toBe('POST /v1/auth/refresh');
});
