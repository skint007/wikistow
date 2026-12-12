# WikiStow phone app

The app for Android and iOS is being built (#1013). It isn't released. What is in `apps/mobile` today signs in to a server, unlocks the vault, lists the spaces and their folders and pages, reads and edits a page, and keeps them on the phone so they show offline: search comes next. It also carries a set of checks that the shared client library runs on a phone. This page says how to run both, and what the checks found.

- [What it is](#what-it-is)
- [What you need](#what-you-need)
- [Run it](#run-it)
- [Signing in](#signing-in)
- [Unlocking](#unlocking)
- [The Pages tab](#the-pages-tab)
- [Reading a page](#reading-a-page)
- [Editing a page](#editing-a-page)
- [Offline](#offline)
- [The checks](#the-checks)
- [What a phone lacks](#what-a-phone-lacks)
- [libsodium](#libsodium)

## What it is

A React Native app, made with [Expo](https://docs.expo.dev), that uses `packages/client` and `packages/contracts` as the browser app does. Its ID in both stores is `dev.skint007.wikistow` (`app.config.js`), which can never change once the app is published. Its version is the release's, as every package's is ([releasing](releasing.md)).

The `android` and `ios` folders are generated from `app.config.js` and aren't kept in the repository. Change the config, not those folders. Once they exist, a build uses them as they are, so after the config or the version changes, make them again with `npx expo prebuild --clean`.

## What you need

- **Android:** the Android SDK with the platform, build tools, NDK and an emulator image that the build asks for, and a current Java. Android Studio brings its own (`jbr`), which works, and installs the SDK when it first opens. Set `ANDROID_HOME` to the SDK and `JAVA_HOME` to that Java.
- **iOS:** a Mac with Xcode, an iOS simulator and CocoaPods. If `xcode-select -p` names the Command Line Tools, set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.

Neither needs a store account. Both need Node on the `PATH` of whatever starts the build, and the first build downloads libsodium's source, 2 MB ([libsodium](#libsodium)).

## Run it

From `apps/mobile`, with an emulator or simulator running:

```sh
pnpm android   # builds, installs and opens the app, and starts the bundler
pnpm ios
```

The first build takes a few minutes. After it, `pnpm start` starts the bundler alone, and the installed app loads from it. Each of the three builds the editor page first (`pnpm editor`, [Editing a page](#editing-a-page)), which the app bundles. The bundler reads `metro.config.js` and `babel.config.js` only when it starts.

`scripts/check-android.sh` does the whole run by itself, and is what CI runs: it builds the app as it ships, with its JavaScript inside, opens it on the device `adb` sees, and fails unless every check passes. With `--emulator` it starts an emulator of its own first.

The app opens on its sign-in screen. Opened by the link `wikistow://checks`, it runs its checks:

```sh
adb shell am start -a android.intent.action.VIEW -d wikistow://checks dev.skint007.wikistow
xcrun simctl openurl booted wikistow://checks
```

It writes each result on the screen and to the device's log, on lines that start `WS1014`:

```sh
adb logcat -s ReactNativeJS:V | grep WS1014
```

On iOS they show in the bundler's own output.

## Signing in

The phone app signs in as the [desktop app](desktop.md) does, through the system browser (`src/sign-in.ts`):

1. The person types the server's address. A bare name is taken as `https://`. Plain `http://` is taken only for the phone itself (`localhost`), as everywhere else, which is for trying the app against a server on the same computer: Android lets only a debug build use it.
2. The app checks that a WikiStow server answers there and calls itself by that address.
3. It makes a random verifier, and opens the browser at the server's sign-in page with the verifier's hash. On iOS that is the system's sign-in sheet, on Android a tab of the person's browser. Both share the browser's cookies and passkeys, which is why sign-in goes through it: an app can use passkeys itself only for domains fixed when it was built.
4. The person signs in there and approves. The page opens `wikistow://signed-in?code=…`, which brings the app back.
5. The app trades the code and its verifier for a session of its own. A code is useless without the verifier, which the app sends only to the server it checked and never to the browser, so a `wikistow://` link from anywhere else signs nobody in.

The session is kept in the phone's secure store (the iOS Keychain, the Android Keystore, through `expo-secure-store`), not copied to another phone with a backup. On Android the app checks the session reached the phone's storage, which `expo-secure-store` 58 doesn't (`written` in `src/device.ts`): on a phone with no room left it says it couldn't keep the sign-in, and ends the session on the server. The app then opens signed in. Each request sends the session cookie and the server's own address as its origin, and none of the phone's own cookies (`src/session.ts`). Signing out forgets the session on the phone at once and tells the server to end it. If the server ends it first, the app says so and asks to sign in again: it asks the server when it opens and each time the person comes back to it. If the server can't be reached, or says nothing for 15 seconds, the app stays signed in and says that instead. Only the server's own answer that it knows no such session signs the app out: a 401 from a proxy in front of it doesn't. Signing out first notes it in a plain file of the app's (`signing-out`, `src/session.ts`), holding a hash of the session, never the session: on iOS every secure store call waits in one line behind an open Face ID prompt, so the clearing can wait, and an app closed meanwhile finishes the sign-out at its next start, telling the server again.

A sign-in can be given up from the app at any point. Given up after the code has gone to the server, the app still waits out of sight for the answer, and ends the session it brings. A sign-in started meanwhile opens the browser only once that is done, since the server refuses a sign-in approved before one of the account's sessions ended. A session the phone can't keep is ended the same way. A `wikistow://signed-in` link that arrives with no sign-in waiting for it, as after the app was closed halfway, signs nobody in, and the app says to start again.

A sign-in given up in the app can leave its page open: the app can't close Android's tab, and the page can be moved to the person's browser. So the verifier of a sign-in that got no code is carried on to the next sign-in to the same server, while the app stays open: approving on either page then signs the app in, where a fresh verifier would make the earlier page's code fail the newer sign-in. A verifier is dropped the moment a code is sent with it.

The server doesn't know a phone from a computer yet: its sign-in page and Settings call the phone "the desktop app".

The checking of an address, the reading of the link and the trading of the code are the desktop app's own code, shared from `packages/client/src/app-sign-in.ts`. `src/device.ts` is the only file that names the phone's browser and store, so the rest runs in Node's tests.

The app's text is in `src/locales`, one file a language, in the phone's language ([translating](translating.md)). iOS tells an app the phone's language only if the app lists that language (`CFBundleLocalizations`), so `app.config.js` lists every language WikiStow ships in.

## Unlocking

Signed in, the app asks for the vault passphrase, opens the vault the server serves and starts the client library's session on it, as the browser does (`src/unlock.ts`, beside `packages/ui/src/vault/open.ts`). The wrapper served is kept on the phone, so the vault opens with no answer from the server too ([Offline](#offline)). The keys it opens to are judged against the ones the phone last unlocked with, its anchor (protocol section 4.6, **When someone else rotated**). Online, the directory is asked first what became of the keys noted (`checkKeys`): from the successor noted beside the anchor where there is one, so a newer chain must run through it, else from the anchor. A valid chain to newer keys is noted as the successor, so the older keys a server may still serve don't open, and newer keys open only where that chain reaches them. Keys the directory shows in place of those noted, without a chain from them, are refused, and so are keys of another identity than the anchor's: what the phone keeps is this account's alone. Keys that don't follow from the anchor are refused as perhaps an attack (`judgeUnlock`). Offline, what was noted stands. Each unlock then moves the anchor to its keys. Before a face, finger or passphrase is asked for, online, the directory is asked too, as the web asks it. Keys replaced elsewhere by a valid chain ask **Did you replace your keys?**: **I did this** goes on to the new passphrase, and **I didn't** says someone else holds them, opens nothing, and points to changing the account password in the browser. Keys put in the anchor's place without a chain are said to be perhaps an attack. Offline, a replacement the phone noted before asks again, and keys newer than the anchor open only once the person said **I did this**, however the phone learnt of them; a replacement found while confirming an offline session keeps the remembered key until then.

**Face ID or a fingerprint.** Where the phone has one set up, the unlock screen offers to unlock with it next time, on unless turned off. The vault key is then kept in the secure store behind the phone's own check (`expo-secure-store`'s `requireAuthentication`): the iOS Keychain for the faces or fingers set up now, or an Android Keystore key that the system drops when one is added. Android takes only a strong (Class 3) check for that, which a camera's face unlock isn't, so there the app offers it only for a fingerprint or a 3D face scan. On Android, keeping the key asks for the finger too.

Beside the key, and outside the check, the app keeps which server, account and vault version it is for (`wikistow.vault.remembered`), so it can tell whether there is a key without asking for a face or finger. When the app opens, it asks the server for the vault version first; after Lock, it does when the person taps "Unlock with …". If the version moved since the key was kept, the passphrase changed somewhere else, and the key is forgotten before anyone is asked, unless the directory shows the keys replaced or put in their place: then the key stays, and the person is asked who replaced them, or warned ([Unlocking](#unlocking)). Otherwise the phone asks for the face or finger and the vault opens with no passphrase.

| What happens | What the app does |
| --- | --- |
| The person cancels the check, or it fails | Keeps the key, and offers the check again beside the passphrase. Unlocking with the passphrase then keeps the key as it is, rather than writing it again, which on Android would ask for the finger once more |
| The phone has no check to offer for now, as while it is locked out after failed tries | Keeps the key, and asks for the passphrase |
| A face or finger was added, so the system dropped the key | Forgets the rest, and asks for the passphrase this time |
| The vault version moved, or the key doesn't open the vault | The same. A moved version first asks the directory about the anchor's keys (`checkKept`): replaced or put in their place, the key stays, and the person is asked who replaced them, or warned |
| The server can't be reached | Keeps the key. With a wrapper kept, checks the version against that one and opens offline; with none, says the server can't be reached |
| The switch is turned off, under the open vault or on the locked screen | Forgets the key. If the phone's storage won't let it, the switch stays on and the app says so |
| Signing out, on the phone or by the server | Forgets the key with the session, at once, and what's kept ([Offline](#offline)). A write of the key still waiting for the face or finger then keeps nothing, and neither does an unlock begun before; an older unlock that ends later leaves a key kept since alone (`keyChanges`, `src/unlock.ts`) |

Lock closes the session and zeroes the keys, and the locked screen takes the tabs' place, with everything they loaded. So does leaving the signed-in screen.

An account with no vault yet is told to set it up in the browser, with a button that opens the server's setup page. The recovery key is used there too: the app's link opens the server's recovery page. A vault in a format this version doesn't open asks for an update.

iOS asks once before an app first uses Face ID, with the line in `app.config.js`, in English whatever the phone's language: the app has no translated `InfoPlist` strings yet.

On the emulator, a fingerprint needs a PIN first: `adb shell locksettings set-pin 1234`, then Settings' fingerprint setup (`adb shell am start -a android.settings.FINGERPRINT_ENROLL`), touching the sensor with `adb emu finger touch 1` and lifting with `adb emu finger remove 1`. Another finger number enrolls another finger.

## The Pages tab

Once the vault is open, the app is tabs at the bottom, as Scott chose on #1013: **Pages** and **You** for now (`src/screens/SignedInTabs.tsx`). Search and New come with their steps, so no tab is there with nothing in it. **You** holds what the signed-in screen showed: the account, the vault's switch and **Lock vault**, the server and **Sign out**.

**Pages** (`src/screens/PagesTab.tsx`) lists the spaces in the order the server gives them, the home space first, then **Shared with me**, as the web's page of that name lists it: each shared space or folder by its own name, with who shared it. A space or shared folder opens to its folders and pages, a folder to its own, each level in the web's order (`childrenInOrder`): a folder's own order where it has one, otherwise by name, folders first. Back is the system's. A page opens to the reader ([Reading a page](#reading-a-page)).

What the rows say comes from `src/pages.ts`, which runs in Node's tests: names with their control and invisible characters shown as `[U+…]` (protocol section 3.3, as the web's `plainText`, and the soft hyphen too), a name put into a sentence isolated so its direction can't carry into the words around it (as the web's `<bdi>`), a folder without an emoji as ⭐, a space without one by its initials, and the web's words where a name doesn't open ("Space", "Unreadable folder", "Untitled"). Rows are ordered by the names as written, as on the web, and shown after. Someone who reads a shared folder sees its published pages only, as on the web: the tree comes from the same client library call (`loadTree`).

The spaces, the shares and each space's tree are loaded apart (TanStack Query, as the web), so either of the first two failing never hides what the other loaded. What was loaded is used again for 30 seconds, then loaded again when a screen asks for it, and on a pull down. A list that can't be loaded says the server can't be reached, or that it couldn't be opened, with **Try again**; one that fails to refresh keeps what it showed and says so above it. A list refused because the server ended the session signs the phone out, as anywhere in the app, and nothing loaded is shown meanwhile. Lock and signing out empty all of it, and give up every request the session still has running: signing out locks the vault the moment it starts, before the phone has finished forgetting the session.

Once the vault is open, each request waits up to 30 seconds for its answer's headers, plus the time its body would take to send at 32 KB a second (`SLOWEST_SEND`), so a file uploading over a weak signal isn't given up while it still goes, and then up to 30 seconds for each part of its body while it is read (`SESSION_WAIT_MS`, `src/deadline.ts`), as the browser does: a large answer on a slow link takes as long as it needs, one that stalls is given up. The body stays a stream, so one the server keeps open, as the tree's changes are, still works, and a reader that stops early closes the connection. Nothing is read from an answer once its session is locked, even one the phone holds already. The app reads text from it as UTF-8 itself: React Native's own `Response` reads a body of bytes as Latin-1.

## Reading a page

A page opens much as the web opens it: its info (`loadPage`), then its shown version, the draft for someone who has one and the publication otherwise (the web opens the publication at a page's bare address, and the draft from its pill; the phone, with no pills yet, shows an editor the draft, as #1030 says), or for an editor of a copy unpublished here its last publication, from what's kept first (`openRevisionOf`). Offline, both come from what's kept (`keptPageInfo`), with the Offline note. The space's changes load an open page again too, and one the server then says is gone or closed to this person stops showing, offline too, until the server opens it again. Its body is rendered by the reader's own rules in the client library (`@wikistow/client/reader`), the pipeline the server's public pages use: `readBody`, `highlightCode`, `renderMath` (MathML, which both phones draw), and `bodyHtml`, which sanitizes it (`src/reader.ts`). Its frontmatter shows as its properties, above the body.

The document goes to a WebView with JavaScript off and a policy that loads nothing but its own style and `data:` images (`react-native-webview`). A wikilink resolves as the web resolves it (`resolveLinked`): by the page's own link table first, then by title and folders among the space's pages as the tree lists them; an entry of the table for a page the tree doesn't list is text, unless a move took that page where this person can open it (`movedTo`), as the web links one; opening a page's old address follows a move too. A link without its own text says the page's title now, as the web says it after a rename. It, and a link to a page's address on the signed-in server, open that page in the app, pushed on the Pages stack; the heading it names isn't scrolled to, as the WebView runs no script. The wikilinks are marked with a value chosen for each read, as the public pages mark theirs, so nothing written in a page can make one. Links are read against the page's own address. Every other web or mail link, a page's address on another server, or one asking for more than the page (`?rev=`, `?view=`), among them, goes out as `wikistow-out:<n>` and opens in the browser: the document holds no network address, so a WebView that follows a link on its own, as Android's does when the app is slow to answer, fetches nothing. Every address goes through the screen's check (`originWhitelist` is `*`, since the WebView opens an address outside it itself, before asking). The page's images show from its attachments (`readAttachment`, kept ones from the phone, and offline only those), up to 8 MB each and 24 MB a page, each use counted, as each is a copy in the document; an SVG shows as an image only, where its scripts never run, as on the web; an image from anywhere else, or one that doesn't open, says it wasn't loaded, as the web's reader does. A link to an attachment shows its name, and the attachments the body neither shows nor links to are listed at the end.

What the web's reader draws only with its own code, Mermaid diagrams, query tables and plugin blocks, shows as its source until the editors bring the web code to the phone. **Open in browser**, at the top, opens the page in the web app. Callouts carry their labels, in the web's words. Offline, a page the server since gave this person only to read shows its publication, not a kept draft; a refusal, or a change to reader, is written into what's kept as soon as the server answers, not in the keeper's turn, which a lock could close first (the refused page goes from its space; a reader's page keeps only the publication the server names now), so a later session offline doesn't show what the server took away, and the keeper keeps the space afresh after. Every later write of that space in the session holds to the answer (`src/access.ts`): the keeper's trees are marked with when they were asked for, so a run already under way, from a tree asked for before the answer, writes neither the page nor a withdrawn publication back, and a reader's page stays at the publication the server named. A write under way when the answer comes is put right once it lands. A tree asked for after the answer is the server's word on it, and ends the hold, and offline the page then opens as that tree keeps it, as does the server opening the page to an editor again. An answer to a load given up, or older than one already taken, changes nothing. A draft, or a refused page, shown before goes from the screen at once, the copy the app has in memory included, until one asked for since has opened, and the header drops its name, while what the server allows opens; if that fails, the failure shows, with **Try again**. A page saved by a newer version of WikiStow says to update; one with nothing published, for someone who reads only the publication, says so.

On Android, the WebView's iOS-only props (`allowsLinkPreview`, `dataDetectorTypes`) abort the app: its renderer asserts on props it doesn't have. They go to iOS only.

## Editing a page

**Edit**, at the top of a page that this person can edit, opens its draft in the web app's own editors: the source editor (CodeMirror), the visual editor (Milkdown), both side by side, and Properties, as the browser shows them. They run in a WebView with script on, from one page built by `apps/mobile-editor` into `apps/mobile/assets/editor/index.html`, which isn't kept in the repository and which the app carries inside it.

**The editor page.** `apps/mobile-editor` mounts `PageEditor` from `packages/ui` on its own, with no app around it. Its build (`vite.config.ts`) makes one file of it: its script and styles inside, the Markdown worker inlined and started from a `blob:`. The vault's, search by meaning's and the workshop's workers, libsodium and the vault, which the editor's modules reach but never run, are stand-ins that refuse to start. In languages other than English, only the editor's, a page's and the shell's words go in (`editor`, `page`, `shell`): the app's other areas, whose few words the editor's modules reach but never show, would be English there. They were most of the catalogs, and the page is 5.7 MB rather than 7.3. Its Content-Security-Policy lets it load nothing: no network, no other page. It says it is at `https://editor.wikistow.invalid/`, an address no request reaches, because a page at an opaque address can't start its worker. The app and the page talk by messages (`src/bridge.ts`): the app opens the page on the draft's Markdown, its attachments, the space's pages and the link table, and in the phone's language; the page sends the text back on each edit, and asks for each image, which the app reads and sends as a `data:` address, at most 8 MB.

**Saving.** The app saves as the web does, with the client library's `Autosave` (`src/editing.ts`): a second after typing stops and at least every ten seconds while it goes on, one save at a time, each a new draft on top of the last, through the client library's page writer as the web's saves go (`createPageWriter`). It saves outside any live session (ADR 0015, decision 8): someone else's save meanwhile is a conflict (`stale-head`), which stops saving, keeps the text, and offers **Copy text** and **Open in browser**: the browser opens the page as saved, without the phone's text, which goes across by copying it there, into the draft or Merge. The draft opened is read from the server, not from what's kept, so edits build on the newest, unless the page has a change waiting on this phone: then the editor opens on that change, with the pages picked for its links. **Edit** shows only online.

**Saving offline.** A save with no connection, or whose answer was lost, goes into this phone's queue (ADR 0009, decision 7), and so does any save while the page has a change waiting there; the status says **Saved on this device**. Files added meanwhile wait in the queue with it. The app sends the queue as the web does (`SignedInTabs`, `useSending`): once online and the session is confirmed, a second after each save into it, and when the server answers again, one sender at a time. Pages and trees it changes load again as it lands, and an open editor goes on from what landed. A change the server refuses stays, with why above the editor: someone else saved the page first, the page is gone or out of reach, or it was refused, with the server's reason. **Try again** (refused only), **Copy text** and **Discard** decide, as the web's offline note offers them; only this phone holds the change, so the choice is made here. Signing out with changes waiting asks first, as they go with what's kept. A save refused otherwise says **Not saved** with **Try again**. Leaving saves what is waiting, and asks before dropping text that still can't be saved. Text that can't be saved because the server ended the session, or took the draft away, is read from the editor and kept in memory, never on disk, while the phone signs out or the editor closes at once. A screen of the app's own, over whatever shows next, then offers it to copy until it is discarded (`src/unsaved.ts`, `RecoveryScreen`); unlike a system alert, it is still there when the app comes back to the front. Lock and Sign out leave that choice to it when the session had ended. The page shows what was saved once it is back.

**On the keyboard.** While something in the visual editor is typed in, its format toolbar rides the keyboard: the screen shrinks the editor to what shows above the keyboard (`KeyboardAvoidingView`), and the editor page fixes the toolbar to its bottom, one row that scrolls sideways (`apps/mobile-editor/src/keyboard.css`). Only the visual editor's text brings it there, not Properties' fields, and its menus keep it in place. The source editor has no toolbar; on iOS the WebView's own bar, with Done, stays under it.

**Adding files.** The editor's **Upload a file** opens the phone's own file picker, and an image pasted is taken as it is. The editor page sends each file to the app, which seals and uploads it for the draft (`pageOperations.uploadAttachment`) and lists it in the next save (`EditSession.attach`); its link goes where the editor puts it, or at the end of the page. A file is taken only while saving goes on, under a version's 200 files, and only if the draft can still be saved with it; one larger than 25 MB, less what sealing adds, isn't read at all. Leaving waits for files being added, and the status says Saving until their links are in. Lock and Sign out don't wait, as an upload may take minutes: files still being added count as not saved, and the person is asked whether to go on without them. A file that can't be added says so.

**Links.** After `[[`, the editor offers the pages a link here may name, as the web works them out for the draft's title (`draftLinkTargets`), and **Create page** for a title no page has. The app makes that page next to this one (`pageOperations.createPage`), under IDs it keeps until the page is made, so one whose answer was lost is refused as made rather than made twice; it then loads the space's tree again, and the link just written means the new page, as on the web. A page that can't be made says so. A link several pages have the title of shows the web's mark, which opens its chooser in the editor; the page picked there, or in the list after `[[`, is sent with every save (`linkChoices`) until a saved link table holds it, as the web's session sends it, and saved with the text unchanged too.

**Not yet on the phone.** Opening the editor offline, from a kept draft, and **Save as a new page** for a change that can't be sent: they come next (#1030).

## Offline

The phone keeps what the Pages tab shows, as the desktop app does (ADR 0009), through the client library's `KeptStore` on the phone's own files (`src/kept.ts`, `src/device.ts`): `kept` in the app's documents, with `items` (sealed pages, trees and the space list), `queue`, `unlock` (unsealed, what unlocking offline reads: the vault wrapper, the last `/api/me` answer, the installation ID and the anchor) and `meta` (whose it all is, with the server, and the trust marks with the contacts record, sealed, as `KeptMarks` keeps them, their writes taking turns across sessions so a locked vault's can't land over a newer one). Each file is written beside itself as `<name>.part`, made `<name>.next` once whole, and only then is the one it replaces removed and it takes its place: the phone has no move that replaces a file in one step, so an app closed in between leaves the new copy whole, which a read takes, and a listing names, when the file itself is gone, and the next write puts in place first. What a session writes is bound to it: once it signs out, a write it still had under way is waited for before the delete, and none after lands. Only base64url names are taken, so none reaches outside its folder. The sealed items are bound to this installation and the person's keys, so a copy restored to another phone opens nothing there; the wrapper is what the server keeps, and lets someone who has the phone guess the passphrase offline, as the server's database does.

**What it keeps.** Every page, as the desktop app does, since a phone is carried where there is no connection; the setting comes with the rest of You. The keeper (`src/keeper.ts`, `keptOperations.keep`) runs after each unlock while online, once back online, and for the spaces the server says changed: while the app is in front and online, it hears the tree's changes (`watchTreeChanges`), loads those spaces again and keeps them, as the web does (`useTreeChanges`), with the list of spaces and shares, and every space when one came or went. A stream that dropped loads everything again once it is back.

**Offline.** The first request with no answer, an answer whose body stalls or drops, or any 5xx, which what's kept then stands in for too (a proxy's page for a server that is down, a gateway's JSON error, or the server failing), takes the app offline (`src/connection.ts`), as the browser's connection does. A request the app gave up itself, as when the vault locks, says nothing of the server. Only an answer's body, or the account check, brings it back online: headers alone can come and then nothing. A request from before the app last went offline or came back can't move it either way, so a partial outage doesn't toss it to and fro, and a read that falls back on what's kept, as on a gateway's own JSON error, takes it offline too. The Pages tab then shows what was kept, with a note saying so, as of when the server last answered or the phone last kept a space, and **Try again**. The app asks the server every 30 seconds while offline, and each time the person comes back to it. Back online, or back in front, what's shown loads again from the server.

**Opening offline.** With no answer when the app opens, it shows the account kept for this session, if the phone kept one, and says the server can't be reached; the unlock then opens from what's kept at once, without waiting on the server again. WikiStow's own refusal, short of a 5xx, is no such case: the app says the server couldn't answer, with **Try again**. The account's answer is kept in one file with a tag of the session it came to, so a later sign-in goes on offline only once it has had an answer of its own, and a write that fails leaves the one before. The passphrase opens the wrapper kept, or the remembered key does behind Face ID or the fingerprint, and the session opens from what's kept (`openKeptSession`). A passphrase the kept wrapper refuses says when the phone last unlocked online, in case the passphrase changed since. Once the server answers, the app runs what opening offline skipped (`confirmSession`), once at a time: a passphrase changed elsewhere, or another installation at the address, locks the vault and forgets the remembered key, whatever the connection does meanwhile; a vault this version can't open asks for an update. The wrapper served then isn't kept: the next online unlock keeps it, once the directory has said the keys it opens to are the person's (`confirmSession`'s `keepWrapper: false`). Until then the Pages tab goes on reading what's kept, the keeper and the tree's changes wait, and the session sends no change to the server, such as a contacts record a read would pin someone into. A passphrase changed elsewhere asks for the new one only once the directory has said what became of the keys.

**Whose it is.** Before a session for an account opens, what was kept for another account, or another server, or with no record of whose it is that reads, is deleted (decision 10). If the phone can't make what it keeps the account's, as with no room left, the vault waits, with **Try again**: nobody could say whose keys it last unlocked with. Signing out deletes everything kept, once the keeper has stopped; work begun before a sign-out, the server's too, keeps nothing after it (`signOuts`). The delete is noted first (`kept-deleting`, beside the folder), so one cut short is finished at the next start, or before the next sign-in, and the sign-out note stays until it is done: a note left about a session already gone, or before a new one is kept, has its delete finished first, and a sign-in isn't kept while that still fails. A note that can't be read, or isn't whole, as one an app closed while writing it leaves, counts as the person's own sign-out of the session kept, which deletes the most. When the server ends the session, only what opens it offline goes, and the pages stay sealed for the same account's next sign-in (the sign-out note says who ended it, so a restart halfway finishes it the same way); the sign-in screen then says whose pages the phone keeps, and that signing in to another account deletes them.

## The checks

`src/checks.ts` runs them in order when the app is opened by `wikistow://checks`.

1. **The engine.** Which of the built-ins the shared packages use are there.
2. **Encryption.** libsodium loads, and the app's native calls are in place of its JavaScript ones ([libsodium](#libsodium)). Each native call is given the same input as the JavaScript one, in every case of `packages/sodium-native/src/parity.ts`, and must give the same bytes or the same refusal. Then the passphrase key must match the one Node derives from the same input, in under a second, and a megabyte sealed and hashed natively must match JavaScript's.
3. **The protocol's vectors.** `packages/client/test/vectors.test.ts`, the same file Node and Chromium run, with nothing changed. The check counts the native calls the tests make, and fails if there are none. The app answers its `vite-plus/test` import with `src/harness.ts`, which has the matchers that file uses. `test/harness.test.ts` runs each of them beside the real one, so a matcher too lax to catch a wrong byte fails there.
4. **The rest of the shared library.** The vectors never call the Markdown reader, the reader's HTML, the tree's order or the three-way merge, so `src/library.ts` runs each on a small page: a table, a wikilink, math, a highlight, tasks and raw HTML must all come out, three nodes must come in their positions' order, and a merge of a table with an emoji in it must line its columns up counting the emoji as one character. `test/library.test.ts` holds Node to the same.
5. **Signing in's parts.** Reading a typed address and a returned link, and making the verifier, each lean on the engine (`URL`, the hash). `src/sign-in-checks.ts` holds the phone to the answers `test/sign-in-checks.test.ts` holds Node to.
6. **A round trip,** if a WikiStow server answers on `http://localhost:3000` with a `/__seed` address that gives a test person's email, password and passphrase: sign in, open the vault, list the spaces and a tree, read a page, hear that space's tree change twice, and give the stream up while it is open, after which the app must stop reading within a second. The test person needs a space named Kitchen with a page in it, and the server must add a page to that space a few seconds after each line in the log that starts `WS1014 listening`. With no answer at all from that address it says so and goes on; a server that answers without a seed is a failure. The app's `fetch` is Expo's own (`expo/fetch`), not React Native's, and the check says so. An Android emulator reaches the computer's port with `adb reverse tcp:3000 tcp:3000`.

On 2026-12-10 all of it passed on an Android emulator (API 36.1) and an iPhone simulator (iOS 27.2), with all 42 vector tests and the native libsodium (#1014, #1017).

## What a phone lacks

React Native's engine, Hermes, is not a browser. What the checks found missing, and what the app does about each:

| Missing | Needed by | In the app |
| --- | --- | --- |
| WebAssembly | libsodium | libsodium compiled into the app, for the calls the client library makes ([libsodium](#libsodium)). For the rest, libsodium's plain-JavaScript copy, from its CommonJS build (`metro.config.js`, `babel.config.js`) |
| Top-level `await` | `packages/client/src/sodium.ts` | The bundler swaps that file for `src/sodium.ts`, and the app waits for libsodium before it loads the client |
| `crypto.getRandomValues` | libsodium, Yjs | `expo-crypto` (`src/polyfills.ts`) |
| `Intl.Segmenter` | `packages/client/src/merge/body.ts` | `@formatjs/intl-segmenter` (`src/polyfills.ts`) |
| `isomorphic-webcrypto` | Yjs's lib0 asks for it under React Native | `src/webcrypto.ts` |
| `toSorted`, `toReversed` and `with` on arrays and typed arrays, and `toSpliced` on arrays | The tree's order (`inTreeOrder`), and more of the client library | Added where missing (`src/array-copies.ts`), checked against Node's own (`test/array-copies.test.ts`) |
| `Intl.PluralRules`, `Intl.ListFormat`, `Intl.RelativeTimeFormat`, `Intl.DisplayNames`, the RegExp `v` flag, `Symbol.dispose` | Some of the shared code, and i18next's plurals | Nothing yet. The vectors and the round trip don't reach them |

One thing differs between the two systems. On iOS a streaming answer reaches the app only with its first bytes: the tree-change stream, whose headers arrive in milliseconds, is handed over after 15 seconds, with the first blank line the server sends to keep it open. On Android it is handed over at once. Whatever takes a stream's answer as the sign that the server is there (ADR 0009, decision 4) has to allow for that on iOS.

## libsodium

Everywhere else WikiStow runs, libsodium is WebAssembly. Hermes has none, and libsodium's plain-JavaScript copy is too slow to unlock with. So `packages/sodium-native` compiles libsodium's C source into the app, and the calls the client library makes go there. Debug builds, on the emulator and the simulator:

| | JavaScript | Native, Android | Native, iOS |
| --- | --- | --- | --- |
| Passphrase key (Argon2id at the vault's limits) | 37 to 42 s | 75 ms | 68 ms |
| Seal 1 MiB | 0.7 s | 1 ms | 1 ms |
| Hash 1 MiB | 1.2 s | 1 ms | 1 ms |
| The 42 vector tests | 5 to 6 s | 0.13 s | 0.12 s |

**What is native.** The 21 calls listed as `BOUND` in `packages/sodium-native/src/bound.ts`: every `crypto_` call `packages/client/src` makes, and `randombytes_buf`. `bound.ts` gives each the arguments, result and refusals of `libsodium-wrappers-sumo`, so the client library doesn't know which it is calling. The conversions (`to_base64`, `from_hex`), `memzero`, the constants and what only tests call stay with the JavaScript copy. `apps/mobile/src/sodium.ts` puts the two together.

**How it is built.** The module is C++ (`cpp/WikistowSodium.cpp`), one method for each libsodium call, and React Native's autolinking builds it into the app with libsodium itself: on Android through `android/CMakeLists.txt`, on iOS through `WikistowSodium.podspec`. Bytes cross as `Uint8Array`s that C++ reads and writes in place, so no key is copied on the way.

**Where libsodium comes from.** `libsodium.json` names one release, with its SHA-256. The first build downloads it (`scripts/fetch-libsodium.mjs`) into a folder of `packages/sodium-native/libsodium` named for the release and its hash, which isn't kept in the repository, and refuses a download with any other hash. Nothing already compiled is taken from anyone. Both builds compile every C file with what libsodium's own `configure` would define, which `cpp/libsodium-config.h` holds in place of running it.

**How it is checked.** `packages/sodium-native/test` runs the same cases in Node, with a stand-in for the native module, and breaks the stand-in one method at a time to show each break is noticed. That covers `bound.ts`. Another test there reads `packages/client/src` and fails if it calls a libsodium function that isn't in `BOUND`, since a call left in JavaScript gives the right bytes and only shows as slowness. The C++ and libsodium's build are covered only on a device, by check 2 above. CI runs that on an Android emulator for every pull request (`mobile-android`). It doesn't build for iOS, so run the app on the simulator after changing either.

**To move to a new libsodium release:**

1. Download the release and its `.minisig` from `download.libsodium.org/libsodium/releases`, and verify it with [Minisign](https://jedisct1.github.io/minisign/) and the key in libsodium's [installation page](https://doc.libsodium.org/installation).
2. Put its version, addresses and `sha256sum` in `libsodium.json`.
3. Run `scripts/configure-defs.sh android` here and `scripts/configure-defs.sh ios` on a Mac, and bring `cpp/libsodium-config.h` in line with what they print.
4. Build and run the app on both systems. An Android build fetches the new release by itself. On iOS, run `pod install` in `apps/mobile/ios` first, or make the folder again with `npx expo prebuild --clean`: the Xcode project names the source's folder, and still names the old one until then.
