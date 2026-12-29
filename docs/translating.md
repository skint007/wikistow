# Translating WikiStow

WikiStow shows its own text (menus, buttons, settings, messages) in the language picked in **Settings → Appearance → Language**. **System** follows the device's language. The choice follows the account, on every device. People's pages are never translated.

- **Improving a translation:** [Catalogs](#catalogs) · [Improving a language](#improving-a-language) · [Style](#style) · [Glossary](#glossary)
- **Writing app text:** [Adding text](#adding-text) · [Plurals and markup](#plurals-and-markup) · [Dates and numbers](#dates-and-numbers)
- **Languages:** [Adding a language](#adding-a-language) · [Trying a language](#trying-a-language) · [The check](#the-check)

## Languages

| Code | Language | Translated by |
| --- | --- | --- |
| `en` | English | The source |
| `es` | Spanish | Machine |
| `fr` | French | Machine |
| `de` | German | Machine |
| `pt-BR` | Portuguese (Brazil) | Machine |
| `it` | Italian | Machine |
| `zh-Hans` | Chinese (Simplified) | Machine |
| `ja` | Japanese | Machine |
| `ko` | Korean | Machine |
| `ru` | Russian | Machine |
| `nb` | Norwegian Bokmål | Machine |

All ten shipped in 0.38.0, translated by machine ([#917](https://github.com/skint007/wikistow/issues/917)). "Machine" means an AI model wrote it and no fluent speaker has checked it yet. The picker says so beside these languages and links here. If you read one of them well, [help improve it](#improving-a-language).

Right-to-left languages, such as Arabic and Hebrew, need layout work first and aren't offered yet.

## Catalogs

Each language's text is a set of JSON files, its catalogs:

| What | Where |
| --- | --- |
| The app (web and desktop) | `packages/ui/src/locales/<code>/<namespace>.json`, one namespace per area of the app, such as `settings` |
| The agent setup guide's steps | `packages/ui/src/agents/guide/<code>/<system>.md`, Markdown, one file each for `linux`, `macos` and `windows`. Commands and code stay as English has them. A language without them shows English |
| The desktop app's own text: its menus, and the clip refusals the web clipper shows | `apps/desktop/src/locales/<code>.json` |
| The phone app's text | `apps/mobile/src/locales/<code>.json` |
| The web clipper | `apps/clipper/src/_locales/<code>/messages.json`, the browser's own format, in folders named as Chrome names the languages (`pt_BR`, `zh_CN`). It follows the browser's language |
| The list of languages | `packages/ui/src/locales/languages.json` |

English (`en`) is the source. Every other language has the same keys, each with its own text:

```json
{
  "appearance": {
    "palette": {
      "use": "Bruk {{name}}",
      "pluginOn": "{{name}} er på her. Kontoens tema er {{theme}}."
    }
  }
}
```

The app's namespaces, each the text of one area:

| Namespace | Holds |
| --- | --- |
| `shell` | The app's frame: sidebar, rail, titlebar, command palette, search, shared components, sign-in and account screens, Administration, error messages |
| `settings` | Settings, the AI assistant and agents, clipping screens, What's new |
| `page` | Reading a page: properties, query tables, history, the table of contents, and the publish, move, copy, delete and unpublish dialogs |
| `editor` | The page editors, live editing, merging and Find on page |
| `sharing` | Sharing, keys and identity, the vault, folders, comments |
| `plugins` | Plugins and the plugin workshop |
| `routes` | Text the route screens draw themselves: setup, invitations, public pages, home and space screens |

Text used in two areas is written in each, so each area's catalog stands alone.

A key a language doesn't have shows English. The app loads only the catalogs of the language it shows.

The web clipper's catalogs are each a list of messages. A message's `description` says where it shows, and its `$NAME$` placeholders, each defined under `placeholders`, stay as English has them. Its counts are messages named `_one`, `_other` and the other plural forms, as the app's are, and each form keeps `$COUNT$`. Every listed language has one, with all its messages, as the browser shows any language the extension has. Its `language` message is the language's code, which picks the plural forms. Its name, **WikiStow Web Clipper**, stays as it is. Its store listings' text in each language is in [web-clipper-store-listing-languages.md](web-clipper-store-listing-languages.md).

```json
{
  "savedTo": {
    "message": "Lagret i $PATH$",
    "placeholders": { "path": { "content": "$1", "example": "Personal / Recipes" } }
  }
}
```

## Improving a language

1. Edit the language's catalogs. Change only the text, never a key.
2. Keep every `{{placeholder}}`, `$t(nesting)` and `<tag>` exactly as English has it. Move them where the sentence needs them.
3. Run `node scripts/locales.ts check`.
4. Open a pull request. Say which language you read, and how well.

When a fluent speaker has read a whole language through, they set its `"machine"` to `false` in `languages.json`, and the picker stops calling it machine-translated.

`node scripts/locales.ts missing <code>` lists the English keys a language has no text for yet.

## Style

WikiStow's English is plain and short: everyday words, short sentences, no jargon a person doesn't need. It is American English: *color*, *canceled*, *favorites*, and *check* a box, not *tick* it. Write each language the same way, as a fluent speaker would write it, not word for word.

Each language addresses the reader one way, everywhere:

| Language | Address |
| --- | --- |
| Spanish | *tú* |
| French | *vous* |
| German | *du* |
| Portuguese (Brazil) | *você* |
| Italian | *tu* |
| Chinese (Simplified) | 你 |
| Japanese | です/ます, without naming the reader where it can be left out |
| Korean | 합니다 for statements, without naming the reader where it can be left out |
| Russian | *вы*, lower case |
| Norwegian Bokmål | *du* |

Keep warnings about keys, passphrases and losing data as strong as the English. Keep product names (WikiStow, OLED) as they are.

## Glossary

Use the same word for a thing on every screen of a language. Add a term here when a translation settles one.

| English | es | fr | de | pt-BR | it | zh-Hans | ja | ko | ru | nb |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| vault | bóveda | coffre | Tresor | cofre | cassaforte | 保险库 | 保管庫 | 보관함 | хранилище | hvelv |
| passphrase | frase de contraseña | phrase secrète | Passphrase | frase secreta | passphrase | 密码短语 | パスフレーズ | 암호 문구 | кодовая фраза | passordfrase |
| recovery key | clave de recuperación | clé de récupération | Wiederherstellungsschlüssel | chave de recuperação | chiave di recupero | 恢复密钥 | 回復キー | 복구 키 | ключ восстановления | gjenopprettingsnøkkel |
| key | clave | clé | Schlüssel | chave | chiave | 密钥 | 鍵 | 키 | ключ | nøkkel |
| page | página | page | Seite | página | pagina | 页面 | ページ | 페이지 | страница | side |
| folder | carpeta | dossier | Ordner | pasta | cartella | 文件夹 | フォルダ | 폴더 | папка | mappe |
| draft | borrador | brouillon | Entwurf | rascunho | bozza | 草稿 | 下書き | 초안 | черновик | utkast |
| publish | publicar | publier | veröffentlichen | publicar | pubblicare | 发布 | 公開する | 게시 | опубликовать | publisere |
| sign in | iniciar sesión | se connecter | anmelden | entrar | accedere | 登录 | サインイン | 로그인 | войти | logge på |
| plugin | plugin | plugin | Plugin | plugin | plugin | 插件 | プラグイン | 플러그인 | плагин | programtillegg |
| theme | tema | thème | Design | tema | tema | 主题 | テーマ | 테마 | тема | tema |
| System (the choice) | Sistema | Système | System | Sistema | Sistema | 跟随系统 | システム | 시스템 | Системный | System |
| space | espacio | espace | Bereich | espaço | spazio | 空间 | スペース | 스페이스 | пространство | område |
| share (the verb) | compartir | partager | teilen | compartilhar | condividere | 共享 | 共有する | 공유 | поделиться | dele |
| owner (of a space) | propietario | propriétaire | Eigentümer | proprietário | proprietario | 所有者 | オーナー | 소유자 | владелец | eier |
| member | miembro | membre | Mitglied | membro | membro | 成员 | メンバー | 멤버 | участник | medlem |
| group | grupo | groupe | Gruppe | grupo | gruppo | 群组 | グループ | 그룹 | группа | gruppe |
| agent | agente | agent | Agent | agente | agente | 智能体 | エージェント | 에이전트 | агент | agent |
| comment | comentario | commentaire | Kommentar | comentário | commento | 评论 | コメント | 댓글 | комментарий | kommentar |
| Trash | Papelera | Corbeille | Papierkorb | Lixeira | Cestino | 回收站 | ゴミ箱 | 휴지통 | Корзина | Papirkurv |
| clip (what the web clipper saves) | recorte | extrait | Clip | recorte | ritaglio | 剪藏 | クリップ | 클립 | фрагмент | klipp |
| screenshot | captura de pantalla | capture d’écran | Screenshot | captura de tela | screenshot | 截图 | スクリーンショット | 스크린샷 | снимок экрана | skjermbilde |
| sign out | cerrar sesión | se déconnecter | abmelden | sair | esci | 退出登录 | サインアウト | 로그아웃 | выйти | logge av |
| offline | sin conexión | hors ligne | offline | offline | offline | 离线 | オフライン | 오프라인 | офлайн | frakoblet |
| template | plantilla | modèle | Vorlage | modelo | modello | 模板 | テンプレート | 템플릿 | шаблон | mal |
| visual editor | editor visual | éditeur visuel | visueller Editor | editor visual | editor visuale | 可视化编辑器 | ビジュアルエディター | 비주얼 편집기 | визуальный редактор | visuell redigering |
| source mode | modo código | mode source | Quelltextmodus | modo código | modalità sorgente | 源码模式 | ソースモード | 소스 모드 | режим исходного текста | kildemodus |
| live editing | edición en directo | édition en direct | Live-Bearbeitung | edição ao vivo | modifica dal vivo | 实时编辑 | ライブ編集 | 실시간 편집 | совместное редактирование | direkteredigering |
| merge | combinar | fusionner | zusammenführen | mesclar | unire | 合并 | マージ | 병합 | объединить | slå sammen |
| library (a server's plugins) | biblioteca | bibliothèque | Bibliothek | biblioteca | libreria | 库 | ライブラリ | 라이브러리 | библиотека | bibliotek |
| public plugin catalog | catálogo público de plugins | catalogue public de plugins | öffentlicher Plugin-Katalog | catálogo público de plugins | catalogo pubblico dei plugin | 公共插件目录 | 公開プラグインカタログ | 공개 플러그인 카탈로그 | общий каталог плагинов | offentlig katalog for programtillegg |
| workshop | taller | atelier | Werkstatt | oficina | laboratorio | 工作室 | ワークショップ | 워크숍 | мастерская | verksted |
| safe mode | modo seguro | mode sans échec | abgesicherter Modus | modo seguro | modalità provvisoria | 安全模式 | セーフモード | 안전 모드 | безопасный режим | sikkermodus |
| trust level | nivel de confianza | niveau de confiance | Vertrauensstufe | nível de confiança | livello di fiducia | 信任级别 | 信頼レベル | 신뢰 수준 | уровень доверия | tillitsnivå |
| page access | acceso a páginas | accès aux pages | Seitenzugriff | acesso às páginas | accesso alle pagine | 页面访问 | ページへのアクセス | 페이지 접근 | доступ к страницам | sidetilgang |
| Settings | Ajustes | Paramètres | Einstellungen | Configurações | Impostazioni | 设置 | 設定 | 설정 | Настройки | Innstillinger |
| share (a shared folder) | recurso compartido | partage | Freigabe | compartilhamento | condivisione | 共享 | 共有 | 공유 | общий ресурс | deling |
| assistant | asistente | assistant | Assistent | assistente | assistente | 助手 | アシスタント | 어시스턴트 | ассистент | assistent |
| fingerprint | huella | empreinte | Fingerabdruck | impressão digital | impronta | 指纹 | フィンガープリント | 지문 | отпечаток | fingeravtrykk |
| revoke | revocar | révoquer | widerrufen | revogar | revocare | 撤销 | 取り消す | 권한 취소 | отозвать | tilbakekalle |
| enroll (an agent) | registrar | inscrire | registrieren | registrar | registrare | 注册 | 登録 | 등록 | зарегистрировать | registrere |
| reader | lector | lecteur | Leser | leitor | lettore | 读者 | 閲覧者 | 열람자 (the access), 독자 (of a page) | читатель | leser |
| editor (the access) | editor | éditeur | Bearbeiter | editor | editor | 编辑者 | 編集者 | 편집자 | редактор | redaktør |
| unpublish | despublicar | dépublier | Veröffentlichung aufheben | despublicar | annullare la pubblicazione | 取消发布 | 公開を取り消す | 게시 취소 | снять с публикации | avpublisere |
| public link | enlace público | lien public | öffentlicher Link | link público | link pubblico | 公开链接 | 公開リンク | 공개 링크 | публичная ссылка | offentlig lenke |
| detach (a published copy) | separar | détacher | lösen | desvincular | scollegare | 分离 | 切り離す | 분리 | отвязать | koble fra |
| property | propiedad | propriété | Eigenschaft | propriedade | proprietà | 属性 | プロパティ | 속성 | свойство | egenskap |
| attachment | adjunto | pièce jointe | Anhang | anexo | allegato | 附件 | 添付ファイル | 첨부 파일 | вложение | vedlegg |

## Adding text

The app's text is never written inline. Each string is a key in an English catalog, drawn with `useT`:

```tsx
import { useT } from '../i18n';

function UseHere({ theme }: { theme: string }) {
  const { t } = useT('settings');
  return <Button>{t('appearance.palette.useHere', { theme })}</Button>;
}
```

- **Keys** are grouped by where the text is (`appearance.palette.useHere`), not by what it says. TypeScript checks every key against the English catalog.
- **Namespaces** are areas of the app. Add one by adding its English file and listing it in `ENGLISH` in `packages/ui/src/i18n/i18n.ts`.
- **Whole sentences.** Never build a sentence from pieces (`` `${t('use')} ${name}` ``): word order differs between languages. Put the whole sentence in one string, with placeholders.
- **Every language at once.** A PR that adds or changes English text writes that text in every language too. The check fails on a translation that no longer matches English's placeholders.
- **Not translated:** what people wrote (page text, names, plugin text), the changelog, and identifiers shown as code.

The desktop app's main process has little text of its own: its menus, and the refusals it sends the web clipper. That text is in `apps/desktop/src/locales/`, read with `wordsFor` (`apps/desktop/src/words.ts`).

The [phone app](mobile.md) keeps its text the same way, in `apps/mobile/src/locales/`, read with `wordsFor` (`apps/mobile/src/words.ts`). It shows the phone's own language, since the account's choice isn't known before signing in.

## Plurals and markup

Counts use plural keys: English has `_one` and `_other`, and each language has the forms its grammar needs (Russian `_one`, `_few`, `_many` and `_other`; Japanese, Chinese and Korean `_other` alone). Pass `count`:

```json
{ "pages_one": "One page", "pages_other": "{{count}} pages" }
```

```tsx
t('pages', { count: 3 });
```

A sentence with a link or bold text in it uses `<Trans>` from `react-i18next`, with numbered tags in the string (`"Read <1>the guide</1>"`), so the whole sentence stays in one string.

## Dates and numbers

Write dates with `day`, `dayTime` and `time` from `packages/ui/src/lib/format.ts`. Anywhere else that formats for a person, pass `formatLocale()` (`packages/ui/src/i18n/format.ts`) where `toLocaleString` or `Intl` took `undefined`. It is the chosen language, or under System the device's own locale with its region. A formatter kept for a module's life goes in `perLocale`.

## Adding a language

1. Add its BCP 47 code to `LANGUAGES` in `packages/contracts/src/routes/accounts.ts`.
2. Add it to `packages/ui/src/locales/languages.json`, with its own name, `"machine"` as it is, and `"shipped": false`.
3. Add its catalogs: a folder in `packages/ui/src/locales/`, a file in `apps/desktop/src/locales/` listed in `CATALOGS` in `apps/desktop/src/words.ts`, and one in `apps/mobile/src/locales/` listed in `CATALOGS` in `apps/mobile/src/words.ts`. The phone app tells iOS about every shipped language by itself. The web clipper's, a folder in `apps/clipper/src/_locales/` under Chrome's name for the language (`clipperFolder` in `scripts/locales.ts`), comes with the language, whole, its `language` message the language's code: the browser shows it as soon as the extension has it. The agent setup guide's steps, a folder in `packages/ui/src/agents/guide/`, can come later: until then the guide shows English.
4. If devices name it by other tags, add them to `ALIASES` in `packages/ui/src/i18n/languages.ts`.
5. Add a column to the [glossary](#glossary) and a row to the address table under [Style](#style).
6. Once `node scripts/locales.ts check --complete` passes and screens look right in it, set `"shipped": true`.

## Trying a language

A development build (`vp dev`) lists every language in the picker, shipped or not, and the pseudo-language. In any other build, run this in the browser console, then reload:

```js
localStorage.setItem('wikistow.languagePreview', '1');
```

The **pseudo-language** shows English accented, bracketed and about a third longer: `⟦Úšé Ĺíĝĥţ ĥéŕé·····⟧`. Text left out of the catalogs shows plain, and text that gets cut off shows its missing bracket. It stays on the device, never with the account.

## The check

`node scripts/locales.ts check` runs in CI ([releasing](releasing.md)). It fails on:

- a key English doesn't have;
- text that doesn't keep English's placeholders (with their formatters), nesting and tags (a plural's `_one` may leave out `{{count}}`), or whose tags don't nest;
- a catalog file under a name English has no namespace for, or a folder for a language the list doesn't have;
- a plural form the language doesn't have, or one it needs and lacks;
- empty text;
- a missing key, in a shipped language only. `--complete` fails on one in any language, and runs before languages ship.
