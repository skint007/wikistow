// The setup guide's steps (#1266), the web's own Markdown files
// (`packages/ui/src/agents/guide`), shipped as the app's files (`metro.config.js`
// takes `.md` as an asset) and read when shown. Metro needs each named.

export const GUIDE_SYSTEMS = ['linux', 'macos', 'windows'] as const;
export type GuideSystem = (typeof GUIDE_SYSTEMS)[number];

/** Each language's steps for each system, as asset modules. */
export const GUIDE_FILES: Record<string, Record<GuideSystem, number>> = {
  de: {
    linux: require('../../../packages/ui/src/agents/guide/de/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/de/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/de/windows.md') as number,
  },
  en: {
    linux: require('../../../packages/ui/src/agents/guide/en/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/en/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/en/windows.md') as number,
  },
  es: {
    linux: require('../../../packages/ui/src/agents/guide/es/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/es/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/es/windows.md') as number,
  },
  fr: {
    linux: require('../../../packages/ui/src/agents/guide/fr/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/fr/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/fr/windows.md') as number,
  },
  it: {
    linux: require('../../../packages/ui/src/agents/guide/it/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/it/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/it/windows.md') as number,
  },
  ja: {
    linux: require('../../../packages/ui/src/agents/guide/ja/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/ja/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/ja/windows.md') as number,
  },
  ko: {
    linux: require('../../../packages/ui/src/agents/guide/ko/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/ko/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/ko/windows.md') as number,
  },
  nb: {
    linux: require('../../../packages/ui/src/agents/guide/nb/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/nb/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/nb/windows.md') as number,
  },
  'pt-BR': {
    linux: require('../../../packages/ui/src/agents/guide/pt-BR/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/pt-BR/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/pt-BR/windows.md') as number,
  },
  ru: {
    linux: require('../../../packages/ui/src/agents/guide/ru/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/ru/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/ru/windows.md') as number,
  },
  'zh-Hans': {
    linux: require('../../../packages/ui/src/agents/guide/zh-Hans/linux.md') as number,
    macos: require('../../../packages/ui/src/agents/guide/zh-Hans/macos.md') as number,
    windows: require('../../../packages/ui/src/agents/guide/zh-Hans/windows.md') as number,
  },
};
