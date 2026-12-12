import './src/polyfills';
import { registerRootComponent } from 'expo';
import { LogBox } from 'react-native';
import App from './App';

// What debug builds would show over the tab bar every time, and nobody can
// act on in the app. libsodium's CommonJS build tries WebAssembly first and
// leaves that try's rejection unhandled before it falls back to JavaScript
// (`src/sodium.ts`), and the client library's modules import each other in
// cycles, which Metro warns about. Release builds show neither.
LogBox.ignoreLogs([
  /Property 'WebAssembly' doesn't exist/,
  /^Require cycle: \.\.\/\.\.\/packages\//,
]);

registerRootComponent(App);
