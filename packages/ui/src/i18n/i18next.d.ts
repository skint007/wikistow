import 'i18next';
import type { ENGLISH } from './i18n';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'settings';
    resources: typeof ENGLISH;
  }
}
