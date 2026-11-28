module.exports = {
  root: true,
  extends: '@react-native',
  // src/data, src/lib/{format,random}.ts and src/api/{contract,http,endpoints,messages}.ts are copied
  // from webapp/ by `npm run sync:webapp`: the web version's formatting is kept so the copies stay
  // byte-identical. server/ is its own package with its own checks.
  ignorePatterns: [
    'webapp/', 'server/', 'android/', 'ios/', 'scripts/', 'src/data/', 'src/lib/format.ts', 'src/lib/random.ts',
    'src/api/contract.ts', 'src/api/http.ts', 'src/api/endpoints.ts', 'src/api/messages.ts',
  ],
  overrides: [{files: ['jest.setup.js', '__tests__/**'], env: {jest: true}}],
};
