module.exports = {
  preset: 'react-native',
  setupFiles: ['./jest.setup.js'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/webapp/', '<rootDir>/server/'],
  modulePathIgnorePatterns: ['<rootDir>/webapp/', '<rootDir>/server/'],
  transformIgnorePatterns: [
    'node_modules/(?!(@react-native|react-native|@react-navigation|react-native-.*|phosphor-react-native|@react-native-async-storage)/)',
  ],
};
