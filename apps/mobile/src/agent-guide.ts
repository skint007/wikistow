// The setup guide's steps (#1266): the web's own Markdown files
// (`packages/ui/src/agents/guide`), bundled as their text, as What's new
// bundles CHANGELOG.md (`markdown-transformer.js`).
import deLinux from '../../../packages/ui/src/agents/guide/de/linux.md';
import deMacos from '../../../packages/ui/src/agents/guide/de/macos.md';
import deWindows from '../../../packages/ui/src/agents/guide/de/windows.md';
import enLinux from '../../../packages/ui/src/agents/guide/en/linux.md';
import enMacos from '../../../packages/ui/src/agents/guide/en/macos.md';
import enWindows from '../../../packages/ui/src/agents/guide/en/windows.md';
import esLinux from '../../../packages/ui/src/agents/guide/es/linux.md';
import esMacos from '../../../packages/ui/src/agents/guide/es/macos.md';
import esWindows from '../../../packages/ui/src/agents/guide/es/windows.md';
import frLinux from '../../../packages/ui/src/agents/guide/fr/linux.md';
import frMacos from '../../../packages/ui/src/agents/guide/fr/macos.md';
import frWindows from '../../../packages/ui/src/agents/guide/fr/windows.md';
import itLinux from '../../../packages/ui/src/agents/guide/it/linux.md';
import itMacos from '../../../packages/ui/src/agents/guide/it/macos.md';
import itWindows from '../../../packages/ui/src/agents/guide/it/windows.md';
import jaLinux from '../../../packages/ui/src/agents/guide/ja/linux.md';
import jaMacos from '../../../packages/ui/src/agents/guide/ja/macos.md';
import jaWindows from '../../../packages/ui/src/agents/guide/ja/windows.md';
import koLinux from '../../../packages/ui/src/agents/guide/ko/linux.md';
import koMacos from '../../../packages/ui/src/agents/guide/ko/macos.md';
import koWindows from '../../../packages/ui/src/agents/guide/ko/windows.md';
import nbLinux from '../../../packages/ui/src/agents/guide/nb/linux.md';
import nbMacos from '../../../packages/ui/src/agents/guide/nb/macos.md';
import nbWindows from '../../../packages/ui/src/agents/guide/nb/windows.md';
import ptBRLinux from '../../../packages/ui/src/agents/guide/pt-BR/linux.md';
import ptBRMacos from '../../../packages/ui/src/agents/guide/pt-BR/macos.md';
import ptBRWindows from '../../../packages/ui/src/agents/guide/pt-BR/windows.md';
import ruLinux from '../../../packages/ui/src/agents/guide/ru/linux.md';
import ruMacos from '../../../packages/ui/src/agents/guide/ru/macos.md';
import ruWindows from '../../../packages/ui/src/agents/guide/ru/windows.md';
import zhHansLinux from '../../../packages/ui/src/agents/guide/zh-Hans/linux.md';
import zhHansMacos from '../../../packages/ui/src/agents/guide/zh-Hans/macos.md';
import zhHansWindows from '../../../packages/ui/src/agents/guide/zh-Hans/windows.md';

export const GUIDE_SYSTEMS = ['linux', 'macos', 'windows'] as const;
export type GuideSystem = (typeof GUIDE_SYSTEMS)[number];

/** Each language's steps for each system, as Markdown. */
export const GUIDE_FILES: Record<string, Record<GuideSystem, string>> = {
  de: { linux: deLinux, macos: deMacos, windows: deWindows },
  en: { linux: enLinux, macos: enMacos, windows: enWindows },
  es: { linux: esLinux, macos: esMacos, windows: esWindows },
  fr: { linux: frLinux, macos: frMacos, windows: frWindows },
  it: { linux: itLinux, macos: itMacos, windows: itWindows },
  ja: { linux: jaLinux, macos: jaMacos, windows: jaWindows },
  ko: { linux: koLinux, macos: koMacos, windows: koWindows },
  nb: { linux: nbLinux, macos: nbMacos, windows: nbWindows },
  'pt-BR': { linux: ptBRLinux, macos: ptBRMacos, windows: ptBRWindows },
  ru: { linux: ruLinux, macos: ruMacos, windows: ruWindows },
  'zh-Hans': { linux: zhHansLinux, macos: zhHansMacos, windows: zhHansWindows },
};
