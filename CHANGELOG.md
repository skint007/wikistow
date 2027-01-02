# Changelog

What changed in each WikiStow release, newest first. The app's **What's new** page shows each release's highlights, and each GitHub Release's notes are made from its entry here. [Releasing](docs/releasing.md#the-changelog) says how to write an entry and when.

## Unreleased

## 0.56.0 - 2027-01-02

### Highlights

#### Fixes

- Offline, one page this device can't read no longer takes its whole space and its search with it.

### Changes

#### App

##### Offline changes and drafts

- Offline, a kept page that is missing or damaged on the device shows as **Untitled** and is left out of search, and every other page of its space opens and is found as usual. (#2017)
- While changes made offline wait on the device and can't be read, deleting a folder is refused if one of them is text in a page inside it. The folder went to the trash, and the text stopped until it was restored. (#2003)

#### Development

- The end-to-end tests share their helpers that lock and unlock the vault, and that type at the end of a page. (#2015)

## 0.56.0-beta.1 - 2027-01-02

### Highlights

#### Fixes

- Offline, one page this device can't read no longer takes its whole space and its search with it.

### Changes

#### App

##### Offline changes and drafts

- Offline, a kept page that is missing or damaged on the device shows as **Untitled** and is left out of search, and every other page of its space opens and is found as usual. (#2017)
- While changes made offline wait on the device and can't be read, deleting a folder is refused if one of them is text in a page inside it. The folder went to the trash, and the text stopped until it was restored. (#2003)

#### Development

- The end-to-end tests share their helpers that lock and unlock the vault, and that type at the end of a page. (#2015)

## 0.55.0 - 2027-01-02

### Highlights

#### Fixes

- Lose your connection in the middle of a sentence, then lock or reload, and WikiStow asks you to merge or review your own words far less often.
- Deleting a folder no longer leaves behind words you typed offline in a page inside it.

### Changes

#### App

##### Offline changes and drafts

- A page that joins its live session with nobody else in it keeps the newer text it shows while the change this device sent is folded in. Going back to older text could end in **Merge…** with your own words if the connection dropped just then. (#1994)
- Words typed just as the connection drops, before they are saved, go in as your own after a lock or a reload, where the device that typed them takes them in within a day. They were taken for someone else's. (#1988)
- A folder's delete waits, for up to five minutes, for text in it that is still held back, as by a page's live session. Deleting a folder while text in its space waits to be sent shows no **Undo**; the folder can be restored from the trash. (#1997)

##### Pages and comments

- **New comments** no longer leaves out a comment on a page made while its tab was hidden. (#1989)
- A page added by someone else just as you come back online after an offline unlock now shows in the sidebar. (#1990)

#### Releases and packaging

- Update `glob`, which packs the desktop app, to 14.0.9. The packed app is the same. (#2002)

#### Development

- The favorites test waits for a settings save before it signs out. (#1998)

## 0.55.0-beta.1 - 2027-01-02

### Highlights

#### Fixes

- Lose your connection in the middle of a sentence, then lock or reload, and WikiStow asks you to merge or review your own words far less often.
- Deleting a folder no longer leaves behind words you typed offline in a page inside it.

### Changes

#### App

##### Offline changes and drafts

- A page that joins its live session with nobody else in it keeps the newer text it shows while the change this device sent is folded in. Going back to older text could end in **Merge…** with your own words if the connection dropped just then. (#1994)
- Words typed just as the connection drops, before they are saved, go in as your own after a lock or a reload, where the device that typed them takes them in within a day. They were taken for someone else's. (#1988)
- A folder's delete waits, for up to five minutes, for text in it that is still held back, as by a page's live session. Deleting a folder while text in its space waits to be sent shows no **Undo**; the folder can be restored from the trash. (#1997)

##### Pages and comments

- **New comments** no longer leaves out a comment on a page made while its tab was hidden. (#1989)
- A page added by someone else just as you come back online after an offline unlock now shows in the sidebar. (#1990)

#### Releases and packaging

- Update `glob`, which packs the desktop app, to 14.0.9. The packed app is the same. (#2002)

#### Development

- The favorites test waits for a settings save before it signs out. (#1998)

## 0.54.0 - 2027-01-02

### Highlights

#### Features

- Point the assistant at a page or folder: type `@` in its chat and choose one from the list. It shows as a badge in your message, with its full path on hover. In the phone app, tap the badge for its path.

#### Fixes

- Leaving a page while offline is instant, and what you typed is kept.
- A page made as the connection dropped is no longer stuck when you moved it somewhere else and the folder it was in was deleted.
- A folder or page made as the connection dropped now shows where you moved it, rather than in its old place until it is sent.

### Changes

#### App

##### AI assistant

- In the assistant chat, refer to pages and folders with `@`. The list has what that assistant can read, and it gets exactly which page or folder you mean. A message that names one deleted, renamed or out of its reach since isn't sent, and says so. (#1982)
- On the phone, refer to pages and folders with `@` in the assistant too, with the same list and badges as the web. (#1982)

##### Offline changes and drafts

- Leaving a page offline while it is edited live no longer waits up to 25 seconds. What you typed is kept on this device at once, and the page goes on from it when you open it again. (#1906)
- Two changes typed offline to the same page in a row no longer come back for **Review** as an overlap with your own text. (#1905)
- A page that may not have reached the server, moved offline out of a folder deleted since, is made where it was moved, with its text and files, instead of stopping for good. (#1961)
- The tree shows a folder or page that may not have reached the server where it was moved offline, also out of a folder deleted since. (#1962)
- A space's pages in the sidebar no longer miss a change made while the tab was hidden or the app offline, if they were still loading as you came back. (#1966)

##### Vault, keys and agents

- A damaged index of the kept pages could lose the version and the pictures a change still waiting on the device was based on, also without replaced keys. They now stay until the change is sent or discarded. (#1967)
- After you replaced your keys, the version a change still waiting on the device was based on could be lost if the device had it only as its last save. It now comes along, and it also stays once someone else saves a newer draft. (#1975)

## 0.54.0-beta.1 - 2027-01-01

### Highlights

#### Features

- Point the assistant at a page or folder: type `@` in its chat and choose one from the list. It shows as a badge in your message, with its full path on hover. In the phone app, tap the badge for its path.

#### Fixes

- Leaving a page while offline is instant, and what you typed is kept.
- A page made as the connection dropped is no longer stuck when you moved it somewhere else and the folder it was in was deleted.
- A folder or page made as the connection dropped now shows where you moved it, rather than in its old place until it is sent.

### Changes

#### App

##### AI assistant

- In the assistant chat, refer to pages and folders with `@`. The list has what that assistant can read, and it gets exactly which page or folder you mean. A message that names one deleted, renamed or out of its reach since isn't sent, and says so. (#1982)
- On the phone, refer to pages and folders with `@` in the assistant too, with the same list and badges as the web. (#1982)

##### Offline changes and drafts

- Leaving a page offline while it is edited live no longer waits up to 25 seconds. What you typed is kept on this device at once, and the page goes on from it when you open it again. (#1906)
- Two changes typed offline to the same page in a row no longer come back for **Review** as an overlap with your own text. (#1905)
- A page that may not have reached the server, moved offline out of a folder deleted since, is made where it was moved, with its text and files, instead of stopping for good. (#1961)
- The tree shows a folder or page that may not have reached the server where it was moved offline, also out of a folder deleted since. (#1962)
- A space's pages in the sidebar no longer miss a change made while the tab was hidden or the app offline, if they were still loading as you came back. (#1966)

##### Vault, keys and agents

- A damaged index of the kept pages could lose the version and the pictures a change still waiting on the device was based on, also without replaced keys. They now stay until the change is sent or discarded. (#1967)
- After you replaced your keys, the version a change still waiting on the device was based on could be lost if the device had it only as its last save. It now comes along, and it also stays once someone else saves a newer draft. (#1975)

## 0.53.0 - 2027-01-01

### Highlights

#### Fixes

- If your connection drops while you replace your keys in a browser or the desktop app, your old passphrase still opens what it kept until you are back online.
- Opening the Assistant beside a page no longer shows "Something went wrong".
- A file you add to a page that is too large for your server is refused at once, without the page freezing while it is encrypted.
- A folder made as the connection dropped is no longer stuck when you moved it somewhere else and the folder it was in was deleted.
- In a live session, the source editor stays where you are when someone else changes the page above you.

### Changes

#### App

##### Offline changes and drafts

- A folder that may not have reached the server, moved offline out of a folder deleted since, is made where it was moved, with the pages in it, instead of stopping for good. (#1951)
- Offline, after loading a tab again, **Merge…** with another tab's change opens however many saves the device hadn't kept yet. (#1903)
- Offline, the page chat says at once that an edit needs a connection, instead of first waiting up to 25 seconds for a save. (#1906)
- The page tree no longer misses a change made while it is still loading, as a task checked off just before you left its space, or what changed while the connection to the server was down. (#1742)

##### Pages, copies and comments

- In a window at least 1200 pixels wide, opening the Assistant on a page showed "Something went wrong" in place of the app until you pressed **Try again**. It happened since 0.46.0. (#1978)

##### Editor

- A file added to a page that is over the server's limit is refused before it is encrypted and sent, once the server runs this version too. The phone now says that such a file is too large, rather than to try again. (#1953)
- The source editor no longer scrolls away when someone else's change comes in above your cursor, most of all just after **Split** opens. (#1790)
- In **Split**, a file added in the source side no longer runs into the next block when its paragraph is deleted before it has uploaded, and stays in its table cell when another cell is typed in. (#1829)
- A box checked in the visual editor while a long text is being checked stays under its own heading, where two sections with the same list changed places. (#1830)

##### Vault, keys and agents

- In a browser and the desktop app, after replaced keys landed with no answer, neither passphrase opened the vault offline, and the old one got a false attack warning. The old one now opens it until the first unlock online with the new one. (#1948)
- After you replaced your keys, a damaged index of the kept pages could lose the version and the pictures a change still waiting on the device was based on. They now come along. (#1851)

#### Releases and packaging

- Security fixes in the tools that build and test WikiStow: ws 7.5.16 and 8.23.4, and js-yaml 4.3.3. (#1959)

## 0.53.0-beta.2 - 2027-01-01

### Highlights

#### Fixes

- Opening the Assistant beside a page no longer shows "Something went wrong".

### Changes

#### App

##### Pages, copies and comments

- In a window at least 1200 pixels wide, opening the Assistant on a page showed "Something went wrong" in place of the app until you pressed **Try again**. It happened since 0.46.0. (#1978)

## 0.53.0-beta.1 - 2027-01-01

### Highlights

#### Fixes

- If your connection drops while you replace your keys in a browser or the desktop app, your old passphrase still opens what it kept until you are back online.
- A file you add to a page that is too large for your server is refused at once, without the page freezing while it is encrypted.
- A folder made as the connection dropped is no longer stuck when you moved it somewhere else and the folder it was in was deleted.
- In a live session, the source editor stays where you are when someone else changes the page above you.

### Changes

#### App

##### Offline changes and drafts

- A folder that may not have reached the server, moved offline out of a folder deleted since, is made where it was moved, with the pages in it, instead of stopping for good. (#1951)
- Offline, after loading a tab again, **Merge…** with another tab's change opens however many saves the device hadn't kept yet. (#1903)
- Offline, the page chat says at once that an edit needs a connection, instead of first waiting up to 25 seconds for a save. (#1906)
- The page tree no longer misses a change made while it is still loading, as a task checked off just before you left its space, or what changed while the connection to the server was down. (#1742)

##### Editor

- A file added to a page that is over the server's limit is refused before it is encrypted and sent, once the server runs this version too. The phone now says that such a file is too large, rather than to try again. (#1953)
- The source editor no longer scrolls away when someone else's change comes in above your cursor, most of all just after **Split** opens. (#1790)
- In **Split**, a file added in the source side no longer runs into the next block when its paragraph is deleted before it has uploaded, and stays in its table cell when another cell is typed in. (#1829)
- A box checked in the visual editor while a long text is being checked stays under its own heading, where two sections with the same list changed places. (#1830)

##### Vault, keys and agents

- In a browser and the desktop app, after replaced keys landed with no answer, neither passphrase opened the vault offline, and the old one got a false attack warning. The old one now opens it until the first unlock online with the new one. (#1948)
- After you replaced your keys, a damaged index of the kept pages could lose the version and the pictures a change still waiting on the device was based on. They now come along. (#1851)

#### Releases and packaging

- Security fixes in the tools that build and test WikiStow: ws 7.5.16 and 8.23.4, and js-yaml 4.3.3. (#1959)

## 0.52.0 - 2027-01-01

### Highlights

#### Fixes

- The desktop app no longer goes offline, and stays there, after you add a large file.
- If your connection drops while you replace your keys on the phone, your old passphrase still opens what the phone kept until you are back online.
- A task checked off just as the one before it is being sent is no longer left out when the connection drops.
- A folder made as the connection dropped keeps its new name and its pages, even if it was moved elsewhere and the folder it was in was deleted.
- A page opened again after a short connection drop saves at once, rather than saying "Saving…" for 20 seconds.
- An agent's name can be used again after you turned its code down while offline.

### Changes

#### App

##### Offline changes and drafts

- A task checked off just as the offline queue publishes the one before it is no longer left out as changed elsewhere when the connection drops. (#1920)
- A folder made as the connection dropped, then moved elsewhere while the folder it was made in was deleted, no longer loses its new name or stops for good with the pages made in it. (#1759)
- Leaving a page or locking the vault offline tells the server once it is back. The page opened again, or someone else editing it, then saves without waiting 20 seconds. (#1934)
- On a server without HTTP/2, large images loading in one tab no longer make the browser's other tabs say they are offline. (#1849)

##### Phone

- After replaced keys landed with no answer, neither passphrase opened the vault offline, and the old one got a false attack warning. The old one now opens it until the first unlock online with the new one. (#1924)
- On Android, with **Lock when you leave the app** on, replaced keys the server hasn't answered no longer keep the vault open after you leave. The locked screen says to try the new passphrase, then the old one. (#1911)
- A slow unlock no longer puts back the vault from before a passphrase change, which had the old passphrase open it offline and the new one refused. (#1928)
- After a passphrase change or replaced keys with no answer, the locked screen no longer says that another device made the change. (#1936)

##### Desktop app

- A file over about 10 MB no longer takes the app offline while it goes up, and one too large for the server says so. On Arch, the app could stay offline after that until it was restarted. (#1940)

##### Vault, keys and agents

- A browser tab left open by someone who signed out no longer makes the next person type their passphrase again. (#1918)
- A CLI agent whose code was turned down as the connection dropped no longer holds its name for good. The name is free as you add the next agent, or about an hour later if the vault locked meanwhile. (#1845)

## 0.52.0-beta.1 - 2027-01-01

### Highlights

#### Fixes

- The desktop app no longer goes offline, and stays there, after you add a large file.
- If your connection drops while you replace your keys on the phone, your old passphrase still opens what the phone kept until you are back online.
- A task checked off just as the one before it is being sent is no longer left out when the connection drops.
- A folder made as the connection dropped keeps its new name and its pages, even if it was moved elsewhere and the folder it was in was deleted.
- A page opened again after a short connection drop saves at once, rather than saying "Saving…" for 20 seconds.
- An agent's name can be used again after you turned its code down while offline.

### Changes

#### App

##### Offline changes and drafts

- A task checked off just as the offline queue publishes the one before it is no longer left out as changed elsewhere when the connection drops. (#1920)
- A folder made as the connection dropped, then moved elsewhere while the folder it was made in was deleted, no longer loses its new name or stops for good with the pages made in it. (#1759)
- Leaving a page or locking the vault offline tells the server once it is back. The page opened again, or someone else editing it, then saves without waiting 20 seconds. (#1934)
- On a server without HTTP/2, large images loading in one tab no longer make the browser's other tabs say they are offline. (#1849)

##### Phone

- After replaced keys landed with no answer, neither passphrase opened the vault offline, and the old one got a false attack warning. The old one now opens it until the first unlock online with the new one. (#1924)
- On Android, with **Lock when you leave the app** on, replaced keys the server hasn't answered no longer keep the vault open after you leave. The locked screen says to try the new passphrase, then the old one. (#1911)
- A slow unlock no longer puts back the vault from before a passphrase change, which had the old passphrase open it offline and the new one refused. (#1928)
- After a passphrase change or replaced keys with no answer, the locked screen no longer says that another device made the change. (#1936)

##### Desktop app

- A file over about 10 MB no longer takes the app offline while it goes up, and one too large for the server says so. On Arch, the app could stay offline after that until it was restarted. (#1940)

##### Vault, keys and agents

- A browser tab left open by someone who signed out no longer makes the next person type their passphrase again. (#1918)
- A CLI agent whose code was turned down as the connection dropped no longer holds its name for good. The name is free as you add the next agent, or about an hour later if the vault locked meanwhile. (#1845)

## 0.51.0 - 2026-12-31

### Highlights

#### Fixes

- On the phone, tasks you check off while the connection stalls are all kept and published.
- Saving a change made offline as a new page no longer loses a file this device can't read at that moment.
- Typing in two windows on a page made offline no longer loses one window's text as the page is saved.
- The desktop app no longer opens now and then with its default theme and settings, as if yours were gone.
- Changing your passphrase in one tab while another is waiting for the server no longer leaves the old one unlocking offline.

### Changes

#### App

##### Offline changes and drafts

- When a page is gone and you save your waiting change as a new page, a file that can't be read just then stops it. The app says nothing was saved and to try again. Before, the page was made without the file, and the file was deleted. (#1884)
- A page made offline and open in two windows no longer loses what one typed when the other saves just as the page reaches the server. The second window offers **Merge…** instead. (#1817)
- Leaving a live session no longer hides a change waiting on the device that can't be read just then, which could take your words out of the page as it joined again. (#1772)

##### Phone

- A task checked off while the one before it was still being published is no longer lost, and your own change no longer comes back as someone else's. On Android, that publish no longer keeps the vault open after you leave the app. (#1913)
- On Android, a passphrase change the server hasn't answered no longer keeps the vault open after you leave the app. The locked screen says to try the new passphrase, then the old one. (#1911)
- **Cancel** on the question about unsaved text no longer switches accounts when the vault locked meanwhile. (#1904)

##### Desktop app

- The app no longer opens with its default theme and settings when the computer is busy. (#1915)

##### Vault, keys and agents

- When someone else signs in in another tab, a slow check in your old tab no longer locks their vault or makes the browser forget their unlock. (#1885)
- A slow answer from the server no longer puts back the vault as it was before a passphrase change made in another tab. Offline, the old passphrase then opened the vault and the new one was refused. (#1886)

#### Releases and packaging

- The Mac jobs of `main` and of releases run on the project's own Mac when GitHub has none free, and a release's are tried again by themselves. (#1917)

## 0.51.0-beta.1 - 2026-12-31

### Highlights

#### Fixes

- On the phone, tasks you check off while the connection stalls are all kept and published.
- Saving a change made offline as a new page no longer loses a file this device can't read at that moment.
- Typing in two windows on a page made offline no longer loses one window's text as the page is saved.
- The desktop app no longer opens now and then with its default theme and settings, as if yours were gone.
- Changing your passphrase in one tab while another is waiting for the server no longer leaves the old one unlocking offline.

### Changes

#### App

##### Offline changes and drafts

- When a page is gone and you save your waiting change as a new page, a file that can't be read just then stops it. The app says nothing was saved and to try again. Before, the page was made without the file, and the file was deleted. (#1884)
- A page made offline and open in two windows no longer loses what one typed when the other saves just as the page reaches the server. The second window offers **Merge…** instead. (#1817)
- Leaving a live session no longer hides a change waiting on the device that can't be read just then, which could take your words out of the page as it joined again. (#1772)

##### Phone

- A task checked off while the one before it was still being published is no longer lost, and your own change no longer comes back as someone else's. On Android, that publish no longer keeps the vault open after you leave the app. (#1913)
- On Android, a passphrase change the server hasn't answered no longer keeps the vault open after you leave the app. The locked screen says to try the new passphrase, then the old one. (#1911)
- **Cancel** on the question about unsaved text no longer switches accounts when the vault locked meanwhile. (#1904)

##### Desktop app

- The app no longer opens with its default theme and settings when the computer is busy. (#1915)

##### Vault, keys and agents

- When someone else signs in in another tab, a slow check in your old tab no longer locks their vault or makes the browser forget their unlock. (#1885)
- A slow answer from the server no longer puts back the vault as it was before a passphrase change made in another tab. Offline, the old passphrase then opened the vault and the new one was refused. (#1886)

#### Releases and packaging

- The Mac jobs of `main` and of releases run on the project's own Mac when GitHub has none free, and a release's are tried again by themselves. (#1917)

## 0.50.0 - 2026-12-31

### Highlights

#### Features

- In the desktop app, sign in to several accounts, on one server or more, and switch between them in the account menu. Each keeps its own settings, offline pages and unsent changes.

#### Fixes

- On Android, **Lock when you leave the app** locks the vault as you leave, with a page open in the editor too, once your text is saved.
- On Android, **Lock when you leave the app** now locks within seconds even when the server doesn't answer. What you were writing is kept on the phone and sent later.
- On Android, with **Lock when you leave the app** on, a file you choose in a page's editor is no longer lost. It's added once you unlock.
- Offline, a page you just edited opens on your last save, even after you load the app again.
- Offline, **Lock vault** no longer takes many seconds while a page is open in the editor.
- On the phone, a long paste is no longer lost if you leave the editor before it shows.
- On the phone, **Lock vault** and **Sign out** no longer get stuck if you leave the app before they ask about unsaved changes.

### Changes

#### App

##### Several accounts

- Added: several accounts in the desktop app, with **Add an account** in the account menu. (#1883)
- In the desktop app, signing in to another account no longer deletes the pages and unsent changes kept for the first. (#1883)
- In the desktop app, signing out also deletes that account's settings on this computer. (#1883)
- From version 0.1.5, the web clipper says which account a clip goes to when the desktop app has several. (#1883)

##### Offline changes and drafts

- Loading the app offline right after a save no longer shows the page's text from before it, and what you type next no longer comes back as a conflict with yourself. (#1868)
- On the desktop, a change made offline no longer stops for a missing file when the file couldn't be read for a moment. (#1840)
- Locking the vault, signing out or switching accounts while offline no longer takes up to 25 seconds when the open page has a change that isn't on the server yet. (#1896)
- After an offline spell, **New comments** no longer leaves out a comment on a page this device didn't keep. (#1785)

##### Editor

- A page you pick for a link in one window is no longer replaced by an earlier pick from another window. (#1858)
- Merging with another window's change no longer puts a link back to its old page where that window never chose it. (#1852)

##### Phone

- On Android, **Lock when you leave the app** no longer waits until you come back when an editor is open. (#1855)
- Leaving the editor, and **Save as a new page**, wait for a long paste still being checked. (#1859)
- A question about unsaved text, on **Lock vault**, **Sign out**, a switch of accounts or leaving the editor, is still there when you come back to the app. (#1878)
- With **Lock when you leave the app** on, files chosen on Android with **Attach files** or **Upload a file** are kept while the vault locks, and added at the end of the page after you unlock. (#1891)
- A photo or file chosen before the vault locks is kept if it locks again before you use it. (#1891)
- On Android, a save the server never answers no longer keeps the vault open after you leave the app. A task being published, or a change to your keys, still can for longer. (#1910)
- A task ticked just as the connection stalls comes back as someone else's change less often. (#1910)

##### Vault, keys and agents

- In a browser two people share, an offline unlock that was still being checked no longer leaves the next person's passphrase refused offline. (#1846)

## 0.50.0-beta.2 - 2026-12-31

### Highlights

#### Fixes

- On Android, with **Lock when you leave the app** on, a file you choose in a page's editor is no longer lost. It's added once you unlock.
- On Android, **Lock when you leave the app** now locks within seconds even when the server doesn't answer. What you were writing is kept on the phone and sent later.

### Changes

#### App

##### Phone

- With **Lock when you leave the app** on, files chosen on Android with **Attach files** or **Upload a file** are kept while the vault locks, and added at the end of the page after you unlock. (#1891)
- A photo or file chosen before the vault locks is kept if it locks again before you use it. (#1891)
- On Android, a save the server never answers no longer keeps the vault open after you leave the app. A task being published, or a change to your keys, still can for longer. (#1910)
- A task ticked just as the connection stalls comes back as someone else's change less often. (#1910)

## 0.50.0-beta.1 - 2026-12-31

### Highlights

#### Features

- In the desktop app, sign in to several accounts, on one server or more, and switch between them in the account menu. Each keeps its own settings, offline pages and unsent changes.

#### Fixes

- On Android, **Lock when you leave the app** locks the vault as you leave, with a page open in the editor too, once your text is saved.
- Offline, a page you just edited opens on your last save, even after you load the app again.
- Offline, **Lock vault** no longer takes many seconds while a page is open in the editor.
- On the phone, a long paste is no longer lost if you leave the editor before it shows.
- On the phone, **Lock vault** and **Sign out** no longer get stuck if you leave the app before they ask about unsaved changes.

### Changes

#### App

##### Several accounts

- Added: several accounts in the desktop app, with **Add an account** in the account menu. (#1883)
- In the desktop app, signing in to another account no longer deletes the pages and unsent changes kept for the first. (#1883)
- In the desktop app, signing out also deletes that account's settings on this computer. (#1883)
- From version 0.1.5, the web clipper says which account a clip goes to when the desktop app has several. (#1883)

##### Offline changes and drafts

- Loading the app offline right after a save no longer shows the page's text from before it, and what you type next no longer comes back as a conflict with yourself. (#1868)
- On the desktop, a change made offline no longer stops for a missing file when the file couldn't be read for a moment. (#1840)
- Locking the vault, signing out or switching accounts while offline no longer takes up to 25 seconds when the open page has a change that isn't on the server yet. (#1896)
- After an offline spell, **New comments** no longer leaves out a comment on a page this device didn't keep. (#1785)

##### Editor

- A page you pick for a link in one window is no longer replaced by an earlier pick from another window. (#1858)
- Merging with another window's change no longer puts a link back to its old page where that window never chose it. (#1852)

##### Phone

- On Android, **Lock when you leave the app** no longer waits until you come back when an editor is open. (#1855)
- Leaving the editor, and **Save as a new page**, wait for a long paste still being checked. (#1859)
- A question about unsaved text, on **Lock vault**, **Sign out**, a switch of accounts or leaving the editor, is still there when you come back to the app. (#1878)

##### Vault, keys and agents

- In a browser two people share, an offline unlock that was still being checked no longer leaves the next person's passphrase refused offline. (#1846)

## 0.49.0 - 2026-12-31

### Highlights

#### Features

- On the phone, sign in to several accounts, on one server or more, and switch between them in **You**. Each keeps its own settings, offline pages and unsent changes.

### Changes

#### App

##### Phone

- Added: several accounts in the phone app, with **Add an account** in **You**. (#1866)
- Signing in to another account no longer deletes the pages and unsent changes kept for the first. (#1866)
- Signing out also deletes that account's settings on the phone. (#1866)

##### Signing in

- The page in the browser that approves an app's sign-in has **Use another account**, for an account other than the one signed in there. (#1866)

#### Development

- The e2e specs share one `holdKeeper` helper. (#1876)

## 0.49.0-beta.1 - 2026-12-31

### Highlights

#### Features

- On the phone, sign in to several accounts, on one server or more, and switch between them in **You**. Each keeps its own settings, offline pages and unsent changes.

### Changes

#### App

##### Phone

- Added: several accounts in the phone app, with **Add an account** in **You**. (#1866)
- Signing in to another account no longer deletes the pages and unsent changes kept for the first. (#1866)
- Signing out also deletes that account's settings on the phone. (#1866)

##### Signing in

- The page in the browser that approves an app's sign-in has **Use another account**, for an account other than the one signed in there. (#1866)

#### Development

- The e2e specs share one `holdKeeper` helper. (#1876)

## 0.48.0 - 2026-12-31

### Highlights

#### Fixes

- On the phone, **Lock vault** no longer says a saved page isn't saved while its editor is open in another tab, and the vault locks when idle with an editor open.
- Offline, a page you just edited no longer says someone else changed it when you open it again.
- Adding a chat assistant or an agent again after losing your connection works, and no longer blocks sharing until you lock your vault.
- Changes made offline no longer sit unsent when one tab never gets an answer, or when the desktop app or the phone can't read them for a moment.
- A page full of images on a slow connection no longer makes the app say it's offline.
- A page you pick for a link while offline stays picked when you open the draft again.
- If your connection drops while you save a new passphrase after recovering your vault, WikiStow tells you that the new one may already work.

### Changes

#### App

##### Offline changes and drafts

- Offline, a draft opened again soon after an online save no longer asks you to settle a conflict with your own earlier save. After reloading the app offline, or in another tab, it still can. (#1844)
- A change made offline that gets no answer is given up after 5 minutes, or when the vault locks, and sent again, so it no longer keeps the browser's other tabs from sending theirs. (#1747)
- A send that can't list the changes waiting on the device tries again, and no longer deletes a folder by such a listing. (#1740)
- A page made offline no longer stops with a storage error when one write on the device fails as it is sent. It goes with the next try. (#1741)
- On the web, the page picked for a link in a draft waiting on this device is kept when the draft is opened again, merged with another window's, or taken into a live session. (#1765)
- Without HTTP/2, images that are still loading no longer take the app offline. (#1750)

##### Phone

- **Lock vault** and **Lock when idle** hear from an editor open in another tab, and Lock and Sign out wait for a long paste still being checked. (#1749)
- A change made offline is sent again within half a minute when the phone's storage fails as it is sent, instead of waiting for the next change or connection. (#1739)
- A **Publish** the server fails to answer is tried again after about 30 seconds, not every second. (#1856)

##### Vault, keys and agents

- An agent whose enrollment failed is no longer sent again with the next change to your contacts, where it blocked every later one. If it was recorded after all, it is taken back. (#1816)
- After you replace your keys, one kept page or image that can't be read no longer stops this device from keeping pages for offline use. It goes on without it after three unlocks over a day, and fetches it again. (#1819)
- A passphrase change or **Replace my keys** that finishes after someone else signs in in another tab no longer stops that person from unlocking offline. (#1737)
- Recovery on the web says when it can't tell whether your new passphrase was saved, and so does the unlock page after it. (#1788)

#### Releases and packaging

- Electron 44.13.4, with fixes from Chromium. (#1873)

#### Development

- Vite+ is 1.12.0, node-forge 1.5.0 and minimatch 11.0.27. (#1839)
- The build of the phone's page editor fails if a script in it can't be read. (#1843)

## 0.48.0-beta.2 - 2026-12-30

### Highlights

#### Fixes

- Offline, a page you just edited no longer says someone else changed it when you open it again.

### Changes

#### App

##### Offline changes and drafts

- Offline, a draft opened again soon after an online save no longer asks you to settle a conflict with your own earlier save. After reloading the app offline, or in another tab, it still can. (#1844)

##### Phone

- A **Publish** the server fails to answer is tried again after about 30 seconds, not every second. (#1856)

#### Releases and packaging

- Electron 44.13.4, with fixes from Chromium. (#1873)

## 0.48.0-beta.1 - 2026-12-30

### Highlights

#### Fixes

- On the phone, **Lock vault** no longer says a saved page isn't saved while its editor is open in another tab, and the vault locks when idle with an editor open.
- Adding a chat assistant or an agent again after losing your connection works, and no longer blocks sharing until you lock your vault.
- Changes made offline no longer sit unsent when one tab never gets an answer, or when the desktop app or the phone can't read them for a moment.
- A page full of images on a slow connection no longer makes the app say it's offline.
- A page you pick for a link while offline stays picked when you open the draft again.
- If your connection drops while you save a new passphrase after recovering your vault, WikiStow tells you that the new one may already work.

### Changes

#### App

##### Offline changes and drafts

- A change made offline that gets no answer is given up after 5 minutes, or when the vault locks, and sent again, so it no longer keeps the browser's other tabs from sending theirs. (#1747)
- A send that can't list the changes waiting on the device tries again, and no longer deletes a folder by such a listing. (#1740)
- A page made offline no longer stops with a storage error when one write on the device fails as it is sent. It goes with the next try. (#1741)
- On the web, the page picked for a link in a draft waiting on this device is kept when the draft is opened again, merged with another window's, or taken into a live session. (#1765)
- Without HTTP/2, images that are still loading no longer take the app offline. (#1750)

##### Phone

- **Lock vault** and **Lock when idle** hear from an editor open in another tab, and Lock and Sign out wait for a long paste still being checked. (#1749)
- A change made offline is sent again within half a minute when the phone's storage fails as it is sent, instead of waiting for the next change or connection. (#1739)

##### Vault, keys and agents

- An agent whose enrollment failed is no longer sent again with the next change to your contacts, where it blocked every later one. If it was recorded after all, it is taken back. (#1816)
- After you replace your keys, one kept page or image that can't be read no longer stops this device from keeping pages for offline use. It goes on without it after three unlocks over a day, and fetches it again. (#1819)
- A passphrase change or **Replace my keys** that finishes after someone else signs in in another tab no longer stops that person from unlocking offline. (#1737)
- Recovery on the web says when it can't tell whether your new passphrase was saved, and so does the unlock page after it. (#1788)

#### Development

- Vite+ is 1.12.0, node-forge 1.5.0 and minimatch 11.0.27. (#1839)
- The build of the phone's page editor fails if a script in it can't be read. (#1843)

## 0.47.0 - 2026-12-30

### Highlights

#### Fixes

- A page open in two windows no longer loses what you wrote in one of them: the other shows it, or offers to merge.
- Typing or pasting in the visual editor while it loads a long text, as after a merge, is no longer lost.
- Move a page out of a folder offline, then delete the folder: if the move couldn't go, the folder is no longer deleted with the page in it. The app says so and leaves the choice to you.
- Deleting a page and dropping its unsent changes no longer loses the changes and keeps the page if the device's storage fails partway.
- Folders made offline in two tabs can no longer end up inside each other and never be sent. If yours did, the app offers to move one out.
- After you replace your keys, a damaged file on a device no longer stops it from keeping pages for offline use. WikiStow goes on without it after a day, and tells you what was lost.
- A chat assistant left unfinished because WikiStow locked or closed is removed at the next unlock, which says so, and you can use its name again.
- Uploading a plugin always goes by who you chose sees it, even if that was changed on another device.

### Changes

#### App

##### Editor

- What is typed or pasted in the visual editor while a long text is checked is kept. Where that text changed the same list, table or paragraph in more than words, both versions stay, one after the other. (#1602)
- A long paste over selected text no longer replaces anything written there since. (#1308)
- In **Split**, a file added in the source side goes where it was added when the text around it is edited in the visual side meanwhile. (#1607)
- A task list numbered `1)` right after another numbered list keeps its checkboxes in the visual editor. (#1602)
- The visual editor's link form stays open while a long text is checked, and follows changes to the text under it, so a link sent from it is no longer lost. (#1593)

##### Offline changes and drafts

- A draft open in another window of the same browser no longer saves over text that window never showed. **Publish** says so if another window's text can't be shown yet. Merging two windows' changes no longer drops or brings back text when one of them typed on. (#1784, #1825)
- A folder's delete made offline stops where something moved out of it is still inside. What was typed in the folder since goes before a delete tried again. (#1535)
- **Restore** in the trash no longer waits for a folder's delete that stopped that way. (#1535)
- **Drop my changes** drops a page's changes and records its delete together, or neither. (#1617)
- A move that would put a folder made offline inside itself is refused, a loop left by an earlier version can be moved out of, and deleting a folder beside one no longer hangs. (#1547)
- After you replace your keys, a change made offline, a file or the list of kept pages that can't be read at three unlocks over at least a day is given up, and the app says what it was. A folder's delete that it may matter to stops, so you can look inside first. (#1613)

##### Assistant, plugins and workshop

- A chat assistant whose adding was cut short is taken back at the next unlock, and replacing your keys no longer offers to keep it. (#1419)
- An edit you approved, then stopped before it was made, no longer comes back as waiting for approval. (#1426)
- If a plugin is set to **Shared** or **Only me** on the server and the upload dialog showed the other, nothing is uploaded unless you chose it yourself, and the app says what it is set to. (#1444)
- Clearing the plugin workshop's conversation stops the reply being written. It no longer brings the conversation back, misses a file, or closes a newer conversation. (#1450)

#### Development

- One helper takes the end-to-end tests' screenshots in every size. (#1806)

## 0.47.0-beta.2 - 2026-12-29

### Highlights

#### Fixes

- Typing or pasting in the visual editor while it loads a long text, as after a merge, is no longer lost.
- Two windows with the same page open no longer ask you to merge as the connection comes back when you typed nothing in one of them.

### Changes

#### App

##### Editor

- What is typed or pasted in the visual editor while a long text is checked is kept. Where that text changed the same list, table or paragraph in more than words, both versions stay, one after the other. (#1602)
- A long paste over selected text no longer replaces anything written there since. (#1308)
- In **Split**, a file added in the source side goes where it was added when the text around it is edited in the visual side meanwhile. (#1607)
- A task list numbered `1)` right after another numbered list keeps its checkboxes in the visual editor. (#1602)

##### Offline changes and drafts

- A draft open in two windows no longer asks to merge when the connection comes back and nothing was typed in one of them. **Publish** says so if another window's text can't be shown yet. (#1825)

## 0.47.0-beta.1 - 2026-12-29

### Highlights

#### Fixes

- A page open in two windows no longer loses what you wrote in one of them: the other shows it, or offers to merge.
- Move a page out of a folder offline, then delete the folder: if the move couldn't go, the folder is no longer deleted with the page in it. The app says so and leaves the choice to you.
- Deleting a page and dropping its unsent changes no longer loses the changes and keeps the page if the device's storage fails partway.
- Folders made offline in two tabs can no longer end up inside each other and never be sent. If yours did, the app offers to move one out.
- After you replace your keys, a damaged file on a device no longer stops it from keeping pages for offline use. WikiStow goes on without it after a day, and tells you what was lost.
- A chat assistant left unfinished because WikiStow locked or closed is removed at the next unlock, which says so, and you can use its name again.
- Uploading a plugin always goes by who you chose sees it, even if that was changed on another device.

### Changes

#### App

##### Editor

- The visual editor's link form stays open while a long text is checked, and follows changes to the text under it, so a link sent from it is no longer lost. (#1593)

##### Offline changes and drafts

- A draft open in another window of the same browser no longer saves over text that window never showed. Merging two windows' changes no longer drops or brings back text when one of them typed on. (#1784)
- A folder's delete made offline stops where something moved out of it is still inside. What was typed in the folder since goes before a delete tried again. (#1535)
- **Restore** in the trash no longer waits for a folder's delete that stopped that way. (#1535)
- **Drop my changes** drops a page's changes and records its delete together, or neither. (#1617)
- A move that would put a folder made offline inside itself is refused, a loop left by an earlier version can be moved out of, and deleting a folder beside one no longer hangs. (#1547)
- After you replace your keys, a change made offline, a file or the list of kept pages that can't be read at three unlocks over at least a day is given up, and the app says what it was. A folder's delete that it may matter to stops, so you can look inside first. (#1613)

##### Assistant, plugins and workshop

- A chat assistant whose adding was cut short is taken back at the next unlock, and replacing your keys no longer offers to keep it. (#1419)
- An edit you approved, then stopped before it was made, no longer comes back as waiting for approval. (#1426)
- If a plugin is set to **Shared** or **Only me** on the server and the upload dialog showed the other, nothing is uploaded unless you chose it yourself, and the app says what it is set to. (#1444)
- Clearing the plugin workshop's conversation stops the reply being written. It no longer brings the conversation back, misses a file, or closes a newer conversation. (#1450)

#### Development

- One helper takes the end-to-end tests' screenshots in every size. (#1806)

## 0.46.0 - 2026-12-29

### Highlights

#### Features

- Daily notes: **Today's note** opens the page for today in a folder you choose, and makes it first if there is none, on the web, desktop and phone, offline too.
- Favorites and recent pages: star the pages and folders you use most, and get back to the ones you opened lately. Each list has its own page, under Search on the left or in a tile above your spaces on the phone, and search shows both. Favorites follow you to every device.
- The web app says when a new version is ready and offers to reload. It saves your changes first, and never reloads by itself.
- Switching between the source and visual editors keeps your place: the cursor or selection, and the line you were looking at.
- Expand the editor to fill the window, without the banner, title and sidebar.

#### Fixes

- The editor stays open when the network drops just after you open a page.
- If a device can't save your latest contacts, unlocking it offline opens only your own pages until you're back online, instead of trusting a key you may have declined.
- Opening a page while its offline changes are being sent no longer shows your own changes as someone else's.
- Merging your changes keeps the page someone else chose for a link, and query tables and Linked from follow a link you picked while offline.
- Merging two versions that together have too many files says so at once, on the phone too, and how to make room.

#### UI polish

- The app's English is now American English, in menus, messages and emails.

### Changes

#### App

##### Daily notes, favorites and recent pages

- **Today's note**, in the sidebar, the command palette and the phone's New tab, with a folder and an optional template that follow your account, encrypted. Daily notes link to the day before and after. (#1734)
- Star pages and folders from their menus or the command palette, and put them in order. **Favorites** and **Recent**, the last 20 pages you opened, have pages of their own: in the bar on the left under **Search** on the web and desktop, and in two tiles above your spaces on the phone. Search lists both before you type. Favorites follow your account, encrypted; recent pages stay on the device. (#1733, #1798, #1799)

##### Updates

- A browser tab left open over an update shows "A new version of WikiStow is ready" with **Reload**, also in the account menu. It looks when you come back to the tab or its window or open the account menu, and every 10 minutes. If something can't be saved, it says so and doesn't reload. (#1753, #1802)

##### Editor

- **Source**, **Split** and **Visual** open where you were in the page, with the same text selected and the editor ready to type in, on the web, desktop and phone. (#1763)
- **Expand** at the top right of a draft's editor, or **Expand editor** in the command palette, makes it fill the window. **Shrink** puts it back. (#1764)

##### Drafts and merges

- A draft's editor is no longer replaced by "This page isn’t kept on this device", or another error, when loading the page again fails. What you typed next was lost. (#1794)
- The draft view no longer shows a change this device just sent as a conflict. (#1235)
- Joining a live session no longer takes a change waiting on this device for the page's saved draft when the change can't be read just then. (#1233)
- Saving a merge no longer puts your own choice of page for a link over the one the other version chose. (#1296)
- A page picked for a link in a draft waiting on this device counts at once in query tables and Linked from. (#1301)
- A merge that would keep more files than a page can have says how many there are and what to do before you choose anything, instead of failing as it saves. (#1291)

##### Sharing and keys

- An offline unlock no longer goes by older contacts and plugin choices, with nothing said, after the device couldn't save the newest. (#1560)
- Search on the web and desktop stops finding pages by a declined key as soon as another device's decline arrives. (#1559)
- Plugins no longer get a page in search when its author's key was declined on another device while they searched. (#1557)
- **Share public link…** no longer offers a link that was turned off while the tab was in the background and the dialog was still loading. (#1587)

##### Unlocking and settings

- If you leave Settings, or You on the phone, before a passphrase change ends, the locked screen and Sign out tell you what came of it, also when WikiStow can't tell whether it changed. (#1323)
- If the connection drops while you change your vault passphrase, or set a new one after recovery, WikiStow no longer says it didn't change when it did, as Android could send the change twice. (#1774)

##### Language

- English text uses American spelling and words: Favorites, Color, Canceled, and "check" for "tick". Dates in the server's emails and on public pages read like "December 5, 2026". (#1800)

#### CLI

- Messages and `page history` use American English too, such as "Checked 3, unchecked 1". Error codes and `--json` output are unchanged. (#1800)

## 0.46.0-beta.3 - 2026-12-29

### Highlights

#### Fixes

- The web app says a new version is ready soon after you come back to it, even if its tab was in view the whole time.

### Changes

#### App

##### Updates

- A browser tab looks for a new version when you click back into its window or open the account menu, and every 10 minutes instead of 30. One in view during a server update could take 30 minutes to say so. (#1802)

## 0.46.0-beta.2 - 2026-12-29

### Highlights

#### Fixes

- The editor stays open when the network drops just after you open a page.

#### UI polish

- Favourites are now called Favorites. Favorites and Recent moved out of the pages sidebar: each has its own page, under Search on the left, and a tile above your spaces on the phone.
- The app's English is now American English, in menus, messages and emails.

### Changes

#### App

##### Favorites and recent pages

- **Favorites** and **Recent** are in the bar on the left on the web and desktop, under **Search**, each opening a page of its own. The sidebar above the folder tree has neither. (#1798)
- On the phone, two tiles above your spaces open them, in place of the lists there. (#1799)

##### Drafts and merges

- A draft's editor is no longer replaced by "This page isn’t kept on this device", or another error, when loading the page again fails. What you typed next was lost. (#1794)

##### Language

- English text uses American spelling and words: Favorites, Color, Canceled, and "check" for "tick". Dates in the server's emails and on public pages read like "December 5, 2026". (#1800)

#### CLI

- Messages and `page history` use American English too, such as "Checked 3, unchecked 1". Error codes and `--json` output are unchanged. (#1800)

## 0.46.0-beta.1 - 2026-12-28

### Highlights

#### Features

- Daily notes: **Today's note** opens the page for today in a folder you choose, and makes it first if there is none, on the web, desktop and phone, offline too.
- Favourites and recent pages: star the pages and folders you use most, and get back to the ones you opened lately, from the sidebar, the phone's Spaces screen, or search. Favourites follow you to every device.
- The web app says when a new version is ready and offers to reload. It saves your changes first, and never reloads by itself.
- Switching between the source and visual editors keeps your place: the cursor or selection, and the line you were looking at.
- Expand the editor to fill the window, without the banner, title and sidebar.

#### Fixes

- If a device can't save your latest contacts, unlocking it offline opens only your own pages until you're back online, instead of trusting a key you may have declined.
- Opening a page while its offline changes are being sent no longer shows your own changes as someone else's.
- Merging your changes keeps the page someone else chose for a link, and query tables and Linked from follow a link you picked while offline.
- Merging two versions that together have too many files says so at once, on the phone too, and how to make room.

### Changes

#### App

##### Daily notes, favourites and recent pages

- **Today's note**, in the sidebar, the command palette and the phone's New tab, with a folder and an optional template that follow your account, encrypted. Daily notes link to the day before and after. (#1734)
- Star pages and folders from their menus or the command palette and put them in order. Find them and the last 20 pages you opened in the sidebar, on the phone's Spaces screen, and in search before you type. Favourites follow your account, encrypted; recent pages stay on the device. (#1733)

##### Updates

- A browser tab left open over an update shows "A new version of WikiStow is ready" with **Reload**, also in the account menu. If something can't be saved, it says so and doesn't reload. (#1753)

##### Editor

- **Source**, **Split** and **Visual** open where you were in the page, with the same text selected and the editor ready to type in, on the web, desktop and phone. (#1763)
- **Expand** at the top right of a draft's editor, or **Expand editor** in the command palette, makes it fill the window. **Shrink** puts it back. (#1764)

##### Drafts and merges

- The draft view no longer shows a change this device just sent as a conflict. (#1235)
- Joining a live session no longer takes a change waiting on this device for the page's saved draft when the change can't be read just then. (#1233)
- Saving a merge no longer puts your own choice of page for a link over the one the other version chose. (#1296)
- A page picked for a link in a draft waiting on this device counts at once in query tables and Linked from. (#1301)
- A merge that would keep more files than a page can have says how many there are and what to do before you choose anything, instead of failing as it saves. (#1291)

##### Sharing and keys

- An offline unlock no longer goes by older contacts and plugin choices, with nothing said, after the device couldn't save the newest. (#1560)
- Search on the web and desktop stops finding pages by a declined key as soon as another device's decline arrives. (#1559)
- Plugins no longer get a page in search when its author's key was declined on another device while they searched. (#1557)
- **Share public link…** no longer offers a link that was turned off while the tab was in the background and the dialog was still loading. (#1587)

##### Unlocking and settings

- If you leave Settings, or You on the phone, before a passphrase change ends, the locked screen and Sign out tell you what came of it, also when WikiStow can't tell whether it changed. (#1323)
- If the connection drops while you change your vault passphrase, or set a new one after recovery, WikiStow no longer says it didn't change when it did, as Android could send the change twice. (#1774)

## 0.45.0 - 2026-12-28

### Highlights

#### Features

- You can stay out of the list of people others on your server pick from: turn off Show me in the list of people in Settings → Account. Others then find you only by typing your full name or email.

#### Fixes

- Someone who replaced their keys no longer loses a shared folder when the server is busy as its keys change.
- A key you declined with **Not them?** no longer becomes trusted again because another of your devices saw it for the first time.
- A file that gets stuck on its way no longer keeps your other tabs from sending changes or keeping pages for offline.
- On the phone, a change made offline that needs you to choose now shows on the You tab, in the page list and on the page itself.

#### UI polish

- When you add someone, Enter on part of a name asks you to pick from the list, rather than pick the one person it matches. Their full name works too, not only their email.

### Changes

#### App

##### Sharing

- **Show me in the list of people**, in Settings → Account and when setting up an account, leaves someone out of the list of people for everyone. People they share a space or folder with, and administrators, still see them. (#1735)
- Adding someone takes their full name as well as their email, listed or not. Someone found by name is shown first in the list, to be picked there. (#1735)
- Enter on a name picks only a person or group shown with exactly that name, never one it is part of. (#1735)

##### Keys

- Rotating a shared folder's keys, or removing someone from it, no longer leaves out a member who replaced theirs when the server is busy or fails for a moment: the app says so and you try again. (#1762)
- A member is no longer offered the wrong role, or left out with nothing to tick, when a co-owner's earlier key can't be read as a folder's keys are rotated. (#1762)
- **Finish replacing your keys** no longer says no folder is left when it couldn't work some out. (#1762)
- A key you declined on one device stays declined when another of your devices sees it for the first time: only confirming it takes that back. (#1770)
- A contact's key you confirmed on another device is no longer refused on this one until the vault locks. (#1770)
- A change made offline no longer stops as refused when the connection drops while the app takes up someone's new keys: it goes once you're connected. (#1755)
- Rotating a shared folder's keys no longer leaves out someone who replaced theirs when the connection drops for a moment. (#1755)

##### Offline changes

- Locking the vault while a folder made offline is deleted no longer loses the delete of a page moved into it. (#1745)
- Locking the vault while ticks or a draft are saved offline no longer leaves them without their publish, or a publish stopped for nothing. (#1745)
- After you replace your keys, a change made offline is no longer given up as unreadable after a session that may have read it. (#1752)
- A change made offline that couldn't be sent because the device's storage failed for a moment is tried again after 30 seconds, not only at the next change or reconnect. (#1743)
- A file being sent from the offline queue, or kept for offline, is given up once it stops moving: a download after a minute, an upload in a browser after five, however large the file. Locking the vault gives up both. (#1748)
- A folder made as the connection dropped no longer takes its old name back when it was renamed elsewhere since: the app asks which name stays. (#1758)
- A page moved on another device while a space's page list was still loading no longer stays in its old place when you come back to that space. (#1744)

##### Unlocking and setup

- Keys opened by an unlock, vault setup or recovery that doesn't finish are wiped from memory at once, and an unlock overtaken by a lock no longer makes the next one fail. (#1738)
- A slow unlock no longer keeps its vault for offline use over that of someone who signed in meanwhile in another tab. (#1738)

##### Phone

- **Show me in the list of people** under You → Account, and the same way of finding people. (#1735)
- A change made offline that stopped is marked outside **You** too, with a badge on the tab, a mark on its row, and why on its page, with a way to the choice. **Changes made offline** opens the draft of a page someone else saved first. (#1754)
- After a password change, **Lock vault** and **Sign out** no longer do nothing while an editor whose save was refused is open. (#1751)

#### Server

- `GET /api/people` leaves out accounts that chose not to be listed, with a vault or without, and `POST /api/people/lookup` takes an exact name as well as an email. (#1735)

## 0.45.0-beta.3 - 2026-12-28

### Highlights

#### Fixes

- Someone who replaced their keys no longer loses a shared folder when the server is busy as its keys change.
- A key you declined with **Not them?** no longer becomes trusted again because another of your devices saw it for the first time.

### Changes

#### App

##### Sharing and keys

- Rotating a shared folder's keys, or removing someone from it, no longer leaves out a member who replaced theirs when the server is busy or fails for a moment: the app says so and you try again. (#1762)
- A member is no longer offered the wrong role, or left out with nothing to tick, when a co-owner's earlier key can't be read as a folder's keys are rotated. (#1762)
- **Finish replacing your keys** no longer says no folder is left when it couldn't work some out. (#1762)
- A key you declined on one device stays declined when another of your devices sees it for the first time: only confirming it takes that back. (#1770)
- A contact's key you confirmed on another device is no longer refused on this one until the vault locks. (#1770)

## 0.45.0-beta.2 - 2026-12-28

### Highlights

#### Fixes

- A file that gets stuck on its way no longer keeps your other tabs from sending changes or keeping pages for offline.
- On the phone, a change made offline that needs you to choose now shows on the You tab, in the page list and on the page itself.

### Changes

#### App

##### Offline changes

- Locking the vault while a folder made offline is deleted no longer loses the delete of a page moved into it. (#1745)
- Locking the vault while ticks or a draft are saved offline no longer leaves them without their publish, or a publish stopped for nothing. (#1745)
- After you replace your keys, a change made offline is no longer given up as unreadable after a session that may have read it. (#1752)
- A change made offline that couldn't be sent because the device's storage failed for a moment is tried again after 30 seconds, not only at the next change or reconnect. (#1743)
- A file being sent from the offline queue, or kept for offline, is given up once it stops moving: a download after a minute, an upload in a browser after five, however large the file. Locking the vault gives up both. (#1748)
- A folder made as the connection dropped no longer takes its old name back when it was renamed elsewhere since: the app asks which name stays. (#1758)
- A page moved on another device while a space's page list was still loading no longer stays in its old place when you come back to that space. (#1744)

##### Sharing and keys

- A change made offline no longer stops as refused when the connection drops while the app takes up someone's new keys: it goes once you're connected. (#1755)
- Rotating a shared folder's keys no longer leaves out someone who replaced theirs when the connection drops for a moment. (#1755)

##### Unlocking and setup

- Keys opened by an unlock, vault setup or recovery that doesn't finish are wiped from memory at once, and an unlock overtaken by a lock no longer makes the next one fail. (#1738)
- A slow unlock no longer keeps its vault for offline use over that of someone who signed in meanwhile in another tab. (#1738)

##### Phone

- A change made offline that stopped is marked outside **You** too, with a badge on the tab, a mark on its row, and why on its page, with a way to the choice. **Changes made offline** opens the draft of a page someone else saved first. (#1754)
- After a password change, **Lock vault** and **Sign out** no longer do nothing while an editor whose save was refused is open. (#1751)

## 0.45.0-beta.1 - 2026-12-28

### Highlights

#### Features

- You can stay out of the list of people others on your server pick from: turn off Show me in the list of people in Settings → Account. Others then find you only by typing your full name or email.

#### UI polish

- When you add someone, Enter on part of a name asks you to pick from the list, rather than pick the one person it matches. Their full name works too, not only their email.

### Changes

#### App

##### Sharing

- **Show me in the list of people**, in Settings → Account and when setting up an account, leaves someone out of the list of people for everyone. People they share a space or folder with, and administrators, still see them. (#1735)
- Adding someone takes their full name as well as their email, listed or not. Someone found by name is shown first in the list, to be picked there. (#1735)
- Enter on a name picks only a person or group shown with exactly that name, never one it is part of. (#1735)

##### Phone

- **Show me in the list of people** under You → Account, and the same way of finding people. (#1735)

#### Server

- `GET /api/people` leaves out accounts that chose not to be listed, with a vault or without, and `POST /api/people/lookup` takes an exact name as well as an email. (#1735)

## 0.44.0 - 2026-12-28

### Highlights

#### Fixes

- Leaving the unlock page, or locking, just after you replaced your keys on another device no longer loses changes made offline.
- Changes made offline that went missing after you replaced your keys come back the next time you unlock online on that device. Nothing of them is sent until you choose.
- Signing out in one tab saves what you were typing in the others first, and asks if one of them can't.
- Signing in as someone else in one tab moves the browser's other tabs over to them too, with nothing of the first person's left on show.
- On a server reached over plain HTTP, two open tabs no longer delete pages the other kept for offline use, or send the same changes at once.
- Leaving the unlock page while the vault opens no longer opens a vault nothing in it can be read from.
- If signing out fails while you set up or recover your vault, you can finish it.
- The vault locks when idle after you replace your keys, even if an earlier save never got an answer.
- Undo of a copy dropped between two pages can be finished by pressing it again when the first try fails halfway.

### Changes

#### App

##### Offline changes

- Tabs without Web Locks, as over plain HTTP, take turns keeping pages for offline use, so one no longer deletes what another just kept. They send changes made offline from one tab at a time, and another takes over soon after that tab closes. (#1711)
- A space's tree shows a change queued in another tab while the tree was still loading and you had left the space. (#1698)
- Nothing is sealed on the device with keys that were wiped meanwhile, so changes made offline, kept pages and kept marks stay as they were until the next unlock. (#1712)
- Changes made offline that an earlier version sealed with wiped keys come back as you unlock online, stopped until you try them again or discard them. (#1725)
- Deleting a folder made offline no longer trashes a page whose move into it had stopped. (#1725)
- After you replace your keys, a list of kept pages that can't be read for a moment is no longer replaced by an older one, which could lose the version a change made offline was based on. (#1721)
- A change made offline no longer stops as refused when the connection drops while your contacts are saved: it goes once you're connected. (#1722)

##### Signing out, unlocking and setup

- Signing out has the browser's other tabs save and lock before it counts what waits on the device. It asks about a tab that can't save or doesn't answer. (#1699)
- An unlock whose keys were wiped meanwhile, as by choosing **Use your recovery key**, opens nothing, and a remembered unlock isn't forgotten for it. (#1692)
- After a failed sign-out, vault setup registers the vault and asks for its passphrase, and recovery asks for the recovery key again, rather than go on with wiped keys. (#1705)
- The idle lock starts afresh once keys are replaced, rather than wait for a save of the session before. (#1696)
- A tab whose account changed in another tab locks and starts over as the new person's, vault setup lets go of its recovery key as another tab signs out, and the app says so if something typed wasn't saved. (#1713)
- Vault setup is never offered again once the vault was registered, even if the server can't be reached next or the vault doesn't open. (#1714)

##### Pages, copies and comments

- **Undo** of a copy dropped between two pages goes on from the step that failed when it is pressed again, and works when a neighbour has moved since. (#1704)

##### Phone

- A request that keeps failing while the server answers others no longer takes the app offline and back many times a second. It is tried again after 30 seconds, then less often. (#1701)
- Search, the New tab, Share and the marks for changes not sent yet no longer forget those changes when they can't be read for a moment. (#1703)
- A lock that was still waiting when its session ended no longer stops the next session's editor from taking typing. (#1702)

#### Development

- A poll in an integration test waits up to 30 seconds, as in the browser tests, not 1. (#1719)

## 0.44.0-beta.1 - 2026-12-28

### Highlights

#### Fixes

- Leaving the unlock page, or locking, just after you replaced your keys on another device no longer loses changes made offline.
- Changes made offline that went missing after you replaced your keys come back the next time you unlock online on that device. Nothing of them is sent until you choose.
- Signing out in one tab saves what you were typing in the others first, and asks if one of them can't.
- Signing in as someone else in one tab moves the browser's other tabs over to them too, with nothing of the first person's left on show.
- On a server reached over plain HTTP, two open tabs no longer delete pages the other kept for offline use, or send the same changes at once.
- Leaving the unlock page while the vault opens no longer opens a vault nothing in it can be read from.
- If signing out fails while you set up or recover your vault, you can finish it.
- The vault locks when idle after you replace your keys, even if an earlier save never got an answer.
- Undo of a copy dropped between two pages can be finished by pressing it again when the first try fails halfway.

### Changes

#### App

##### Offline changes

- Tabs without Web Locks, as over plain HTTP, take turns keeping pages for offline use, so one no longer deletes what another just kept. They send changes made offline from one tab at a time, and another takes over soon after that tab closes. (#1711)
- A space's tree shows a change queued in another tab while the tree was still loading and you had left the space. (#1698)
- Nothing is sealed on the device with keys that were wiped meanwhile, so changes made offline, kept pages and kept marks stay as they were until the next unlock. (#1712)
- Changes made offline that an earlier version sealed with wiped keys come back as you unlock online, stopped until you try them again or discard them. (#1725)
- Deleting a folder made offline no longer trashes a page whose move into it had stopped. (#1725)
- After you replace your keys, a list of kept pages that can't be read for a moment is no longer replaced by an older one, which could lose the version a change made offline was based on. (#1721)
- A change made offline no longer stops as refused when the connection drops while your contacts are saved: it goes once you're connected. (#1722)

##### Signing out, unlocking and setup

- Signing out has the browser's other tabs save and lock before it counts what waits on the device. It asks about a tab that can't save or doesn't answer. (#1699)
- An unlock whose keys were wiped meanwhile, as by choosing **Use your recovery key**, opens nothing, and a remembered unlock isn't forgotten for it. (#1692)
- After a failed sign-out, vault setup registers the vault and asks for its passphrase, and recovery asks for the recovery key again, rather than go on with wiped keys. (#1705)
- The idle lock starts afresh once keys are replaced, rather than wait for a save of the session before. (#1696)
- A tab whose account changed in another tab locks and starts over as the new person's, vault setup lets go of its recovery key as another tab signs out, and the app says so if something typed wasn't saved. (#1713)
- Vault setup is never offered again once the vault was registered, even if the server can't be reached next or the vault doesn't open. (#1714)

##### Pages, copies and comments

- **Undo** of a copy dropped between two pages goes on from the step that failed when it is pressed again, and works when a neighbour has moved since. (#1704)

##### Phone

- A request that keeps failing while the server answers others no longer takes the app offline and back many times a second. It is tried again after 30 seconds, then less often. (#1701)
- Search, the New tab, Share and the marks for changes not sent yet no longer forget those changes when they can't be read for a moment. (#1703)
- A lock that was still waiting when its session ended no longer stops the next session's editor from taking typing. (#1702)

#### Development

- A poll in an integration test waits up to 30 seconds, as in the browser tests, not 1. (#1719)

## 0.43.0 - 2026-12-27

### Highlights

#### Fixes

- Signing out asks first when the app can't tell whether your offline changes have been saved, and the sign-in page says so before someone else signs in. It took that for no changes, and deleted them without a word.
- Sign out saves what you typed just before, and warns about it too if it hasn't been sent. If you say no, the vault stays open.
- The vault stays locked while a sign-out waits for the server, and the unlock page says why. What you typed after unlocking again was deleted once the server answered.
- In a browser that can't list its databases, such as Firefox before 126, signing out asks before it deletes changes you made offline, and the sign-in page warns of them.
- Deleting a folder you made offline says that everything in it never sent goes for good, and the button says Delete for good.
- In the desktop app, Delete and Publish do nothing when the changes waiting on the device can't be read for a moment, and say so. Delete could remove a page for good after promising the trash, and Publish could publish an older draft than the one you typed.
- After you replace your keys, pages kept for offline and changes made offline stay on the device when they can't be read for a moment.
- A change made offline is sent again after 30 seconds when the server or a proxy refused it for now, or when a tab in the page's live session was closed. It could wait until you reloaded the app.
- The sidebar shows a page moved, renamed or deleted offline even when that happened, or couldn't be read, while the sidebar was loading.
- A copy or move that finishes into a folder someone just deleted is refused, instead of leaving the page where nobody can find it.
- A copy that was made is no longer said to have failed.
- In split view, text typed in the visual side stays when a file added in the source side finishes uploading.
- What you type in the instant the visual editor appears is saved.
- A comment being sent no longer comes back as unsent text when you close the comments panel or go to another page.
- Finish replacing your keys marks people as Owner only in the spaces they own.
- Sort by name, Publish to another space and Restore wait for a change you made offline that would undo them.
- A change the assistant proposed waits for one you made offline that would undo it.
- A Publish waiting to upload a file is tried again every 30 seconds, not every second, when something in front of the server refuses it.
- A task ticked just before signing out, whose save the server never answered, no longer keeps the vault from locking after the next sign-in.
- After you undo a copy dropped between two pages, the next new page is listed by name again, not first.
- After you decline someone's new key, the app names the spaces it couldn't check, with Try again. It left them out before.

#### UI polish

- Lock when idle in Settings no longer has an info button, which only repeated what the row says.

### Changes

#### App

##### Offline changes

- **Sign out** and **Sign out on this computer** ask first when the changes waiting on the device can't be counted, and the sign-in page says that signing in as someone else may delete some. (#1624)
- Sign out counts the changes waiting on this device after saving what you typed just before, so it warns about that too. Sign out on this computer, in the desktop app, now saves it first as well. If you say no, the vault stays open. (#1659)
- On the desktop, a queue folder that can't be listed is no longer read as empty: the last list stays, and is read again every 5 seconds. **Delete** and **Publish** read what waits before they act, and do nothing if that fails. An item that would go for good stays if the dialog said the trash, until it is confirmed again. (#1627)
- A page whose waiting changes can't be read as it opens is no longer blank: a publication shows with a line saying so and **Try again**, and no editor opens until they are read. (#1627)
- Deleting a folder made offline and never sent says that everything in it never sent goes for good, a page moved into it too, and that only what the server already has goes to the trash. On the web and desktop, the button then says **Delete for good**. (#1641)
- A change held back because another tab is in the page's live session is tried again after 30 seconds, so it goes even if that tab was closed. (#1611)
- A queued draft, or a moved page's files, that the server refuses for now with a 429 or a 5xx of its own is sent again by `Retry-After` or after 30 seconds. What waited behind it, such as its Publish, goes then too. (#1616)
- A change made offline no longer waits until something else changes, or the app is reloaded, when a proxy in front of the server answered it with a 5xx error of its own in JSON: it is sent again after 30 seconds at the latest. (#1640)
- A change another tab makes offline while this one loads a space's sidebar for the first time shows once that load ends. (#1612)
- When the changes waiting on this device can't be read for a moment as the sidebar loads, it shows them once they can be, instead of leaving them out until something else changes. A page moved offline into a folder could show in its old place, and deleting the folder said it held no pages. (#1658)
- **Sort by name** waits for a move to a place in that folder, **Publish to another space** for a delete that would take the copy, and **Restore** for the delete of any other folder in the space. Restoring an item drops its own waiting delete. (#1680)
- Before a change the assistant proposed is made, the chat checks the person's own waiting changes. A move waits for any change to that page or folder, and any change for a delete that would take what it touches. It then says "Your own change made offline goes first. Try again once it is sent." (#1687)
- A Publish put back after its file got no answer starts no send of its own, and waits the usual 30 seconds. (#1683)

##### Signing out and locking

- No tab of the browser unlocks the vault from when a sign-out last counts the changes not sent until it is done or has failed. Setup or recovery already under way still finishes. Over plain HTTP, only the tab signing out knows. (#1679)
- The warnings about changes not sent, before signing out or in as someone else, no longer need `indexedDB.databases()`. (#1678)
- A lock, a page's next save and its draft wait only for the saves of the session they belong to, in the web, desktop and phone apps. (#1682)

##### Pages, copies and comments

- A copy, or a move into another space, that finishes into a folder deleted meanwhile is refused, and a page being moved stays where it was. The page showed in no tree and not in the trash. (#1615)
- A copy that was made is no longer said to have failed when its space's pages were loading again just then, in the sidebar and when copying or moving a whole space. (#1651)
- Closing the comments panel, or going to another page, while a comment is being sent no longer brings its text back to be sent a second time. If sending fails, the text is there with why. (#1643)
- **Undo** of a copy dropped between two items takes away the order that drop gave the folder. Offline, it does nothing and says so. (#1677)

##### Visual editor

- In split, what was typed in the visual side goes into the source before the link of a file that finished uploading there does. (#1619)
- Anything typed in the visual editor in the instant it appears is saved, and reaches everyone in a live session. (#1666)

##### Keys and settings

- After you replace your keys, a queued change that can't be read stops the kept pages from moving to the new keys, so the version it is based on isn't let go of. The next session tries again. After three sessions over at least a day, the pages move without it, and the change stays on the device. (#1620)
- After you replace your keys, unlocking offline while the index of the pages kept for offline use can't be read no longer deletes those pages once you are back online: nothing opens offline until an online unlock has moved them to the new keys. (#1642)
- When changes made offline can't be read after you replaced your keys, the app says they wait on the device, and holds back what would get ahead of them, such as publishing, moving or deleting the pages they're for, until they can be. It acted as though nothing waited, so a Publish sent later could undo an Unpublish. (#1653)
- **Finish replacing your keys** marks people as Owner only in the spaces they own. (#1646)
- **Lock when idle** in Settings no longer has an info button: it only repeated what the row says. On the phone, the notes under **Lock when idle**, **Lock when you leave the app** and **Keep for offline** are shorter. (#1665)
- The warnings after **Not them?** name the spaces whose owner statements couldn't be read, on the web and the phone. On the phone they show again after each unlock until every space could be checked. (#1681)

##### Phone

- The Pages tab starts with a **Spaces** screen, with **New space** and **Shared with me**, in place of the switcher sheet. A space opens over it, so swiping back from a space reaches the list. The app still opens in the space used last. (#1631)
- The **…** of the list and of each space holds **New comments** and **Waiting for you**, and has a dot while there is either. (#1631)
- On the phone, deleting a page or folder made offline and never sent asks again, saying it goes for good, if it first said the trash because the phone couldn't list its unsent changes. (#1633)
- On the phone, the sign-in screen warns that signing in can delete changes made offline even when it can't read whose they are, and says so when it can't count them. (#1634)
- When the server refuses a page while a draft of it is being saved on the phone, the version the draft is based on stays until the change is settled. (#1610)
- A space the phone let go of after its access ended no longer comes back offline when a write of it was under way. (#1637)
- After **Not them?**, the phone downloads each page for the search index once, not twice. (#1623)
- On Android 16 and later, Back keeps working after a text field was used on a screen left since. (#1638)
- A page moved or a folder made offline shows in the right place even when the waiting changes couldn't be read as the tree loaded. (#1674)
- A comment is no longer sent twice when its page goes and comes back while it is being sent. (#1673)

#### Releases and packaging

- Security fixes in the tools that build and test WikiStow: semver 6.3.2 and 7.8.6, and minimatch 11.0.10. Nothing WikiStow ships used the old ones. (#1670)

#### Development

- A flaky test of slow text in the visual editor says how long a read takes instead of timing the machine. (#1636)

## 0.43.0-beta.2 - 2026-12-27

### Highlights

#### Fixes

- The vault stays locked while a sign-out waits for the server, and the unlock page says why. What you typed after unlocking again was deleted once the server answered.
- In a browser that can't list its databases, such as Firefox before 126, signing out asks before it deletes changes you made offline, and the sign-in page warns of them.
- Sort by name, Publish to another space and Restore wait for a change you made offline that would undo them.
- A change the assistant proposed waits for one you made offline that would undo it.
- A Publish waiting to upload a file is tried again every 30 seconds, not every second, when something in front of the server refuses it.
- A task ticked just before signing out, whose save the server never answered, no longer keeps the vault from locking after the next sign-in.
- After you undo a copy dropped between two pages, the next new page is listed by name again, not first.
- After you decline someone's new key, the app names the spaces it couldn't check, with Try again. It left them out before.

### Changes

#### App

##### Offline changes

- **Sort by name** waits for a move to a place in that folder, **Publish to another space** for a delete that would take the copy, and **Restore** for the delete of any other folder in the space. Restoring an item drops its own waiting delete. (#1680)
- Before a change the assistant proposed is made, the chat checks the person's own waiting changes. A move waits for any change to that page or folder, and any change for a delete that would take what it touches. It then says "Your own change made offline goes first. Try again once it is sent." (#1687)
- A Publish put back after its file got no answer starts no send of its own, and waits the usual 30 seconds. (#1683)

##### Signing out and locking

- No tab of the browser unlocks the vault from when a sign-out last counts the changes not sent until it is done or has failed. Setup or recovery already under way still finishes. Over plain HTTP, only the tab signing out knows. (#1679)
- The warnings about changes not sent, before signing out or in as someone else, no longer need `indexedDB.databases()`. (#1678)
- A lock, a page's next save and its draft wait only for the saves of the session they belong to, in the web, desktop and phone apps. (#1682)

##### Copies and keys

- **Undo** of a copy dropped between two items takes away the order that drop gave the folder. Offline, it does nothing and says so. (#1677)
- The warnings after **Not them?** name the spaces whose owner statements couldn't be read, on the web and the phone. On the phone they show again after each unlock until every space could be checked. (#1681)

##### Phone

- A page moved or a folder made offline shows in the right place even when the waiting changes couldn't be read as the tree loaded. (#1674)
- A comment is no longer sent twice when its page goes and comes back while it is being sent. (#1673)

#### Releases and packaging

- Security fixes in the tools that build and test WikiStow: semver 6.3.2 and 7.8.6, and minimatch 11.0.10. Nothing WikiStow ships used the old ones. (#1670)

## 0.43.0-beta.1 - 2026-12-27

### Highlights

#### Fixes

- Signing out asks first when the app can't tell whether your offline changes have been saved, and the sign-in page says so before someone else signs in. It took that for no changes, and deleted them without a word.
- Sign out saves what you typed just before, and warns about it too if it hasn't been sent. If you say no, the vault stays open.
- Deleting a folder you made offline says that everything in it never sent goes for good, and the button says Delete for good.
- In the desktop app, Delete and Publish do nothing when the changes waiting on the device can't be read for a moment, and say so. Delete could remove a page for good after promising the trash, and Publish could publish an older draft than the one you typed.
- After you replace your keys, pages kept for offline and changes made offline stay on the device when they can't be read for a moment.
- A change made offline is sent again after 30 seconds when the server or a proxy refused it for now, or when a tab in the page's live session was closed. It could wait until you reloaded the app.
- The sidebar shows a page moved, renamed or deleted offline even when that happened, or couldn't be read, while the sidebar was loading.
- A copy or move that finishes into a folder someone just deleted is refused, instead of leaving the page where nobody can find it.
- A copy that was made is no longer said to have failed.
- In split view, text typed in the visual side stays when a file added in the source side finishes uploading.
- What you type in the instant the visual editor appears is saved.
- A comment being sent no longer comes back as unsent text when you close the comments panel or go to another page.
- Finish replacing your keys marks people as Owner only in the spaces they own.

#### UI polish

- Lock when idle in Settings no longer has an info button, which only repeated what the row says.

### Changes

#### App

##### Offline changes

- **Sign out** and **Sign out on this computer** ask first when the changes waiting on the device can't be counted, and the sign-in page says that signing in as someone else may delete some. (#1624)
- Sign out counts the changes waiting on this device after saving what you typed just before, so it warns about that too. Sign out on this computer, in the desktop app, now saves it first as well. If you say no, the vault stays open. (#1659)
- On the desktop, a queue folder that can't be listed is no longer read as empty: the last list stays, and is read again every 5 seconds. **Delete** and **Publish** read what waits before they act, and do nothing if that fails. An item that would go for good stays if the dialog said the trash, until it is confirmed again. (#1627)
- A page whose waiting changes can't be read as it opens is no longer blank: a publication shows with a line saying so and **Try again**, and no editor opens until they are read. (#1627)
- Deleting a folder made offline and never sent says that everything in it never sent goes for good, a page moved into it too, and that only what the server already has goes to the trash. On the web and desktop, the button then says **Delete for good**. (#1641)
- A change held back because another tab is in the page's live session is tried again after 30 seconds, so it goes even if that tab was closed. (#1611)
- A queued draft, or a moved page's files, that the server refuses for now with a 429 or a 5xx of its own is sent again by `Retry-After` or after 30 seconds. What waited behind it, such as its Publish, goes then too. (#1616)
- A change made offline no longer waits until something else changes, or the app is reloaded, when a proxy in front of the server answered it with a 5xx error of its own in JSON: it is sent again after 30 seconds at the latest. (#1640)
- A change another tab makes offline while this one loads a space's sidebar for the first time shows once that load ends. (#1612)
- When the changes waiting on this device can't be read for a moment as the sidebar loads, it shows them once they can be, instead of leaving them out until something else changes. A page moved offline into a folder could show in its old place, and deleting the folder said it held no pages. (#1658)

##### Pages, copies and comments

- A copy, or a move into another space, that finishes into a folder deleted meanwhile is refused, and a page being moved stays where it was. The page showed in no tree and not in the trash. (#1615)
- A copy that was made is no longer said to have failed when its space's pages were loading again just then, in the sidebar and when copying or moving a whole space. (#1651)
- Closing the comments panel, or going to another page, while a comment is being sent no longer brings its text back to be sent a second time. If sending fails, the text is there with why. (#1643)

##### Visual editor

- In split, what was typed in the visual side goes into the source before the link of a file that finished uploading there does. (#1619)
- Anything typed in the visual editor in the instant it appears is saved, and reaches everyone in a live session. (#1666)

##### Keys and settings

- After you replace your keys, a queued change that can't be read stops the kept pages from moving to the new keys, so the version it is based on isn't let go of. The next session tries again. After three sessions over at least a day, the pages move without it, and the change stays on the device. (#1620)
- After you replace your keys, unlocking offline while the index of the pages kept for offline use can't be read no longer deletes those pages once you are back online: nothing opens offline until an online unlock has moved them to the new keys. (#1642)
- When changes made offline can't be read after you replaced your keys, the app says they wait on the device, and holds back what would get ahead of them, such as publishing, moving or deleting the pages they're for, until they can be. It acted as though nothing waited, so a Publish sent later could undo an Unpublish. (#1653)
- **Finish replacing your keys** marks people as Owner only in the spaces they own. (#1646)
- **Lock when idle** in Settings no longer has an info button: it only repeated what the row says. On the phone, the notes under **Lock when idle**, **Lock when you leave the app** and **Keep for offline** are shorter. (#1665)

##### Phone

- The Pages tab starts with a **Spaces** screen, with **New space** and **Shared with me**, in place of the switcher sheet. A space opens over it, so swiping back from a space reaches the list. The app still opens in the space used last. (#1631)
- The **…** of the list and of each space holds **New comments** and **Waiting for you**, and has a dot while there is either. (#1631)
- On the phone, deleting a page or folder made offline and never sent asks again, saying it goes for good, if it first said the trash because the phone couldn't list its unsent changes. (#1633)
- On the phone, the sign-in screen warns that signing in can delete changes made offline even when it can't read whose they are, and says so when it can't count them. (#1634)
- When the server refuses a page while a draft of it is being saved on the phone, the version the draft is based on stays until the change is settled. (#1610)
- A space the phone let go of after its access ended no longer comes back offline when a write of it was under way. (#1637)
- After **Not them?**, the phone downloads each page for the search index once, not twice. (#1623)
- On Android 16 and later, Back keeps working after a text field was used on a screen left since. (#1638)

#### Development

- A flaky test of slow text in the visual editor says how long a read takes instead of timing the machine. (#1636)

## 0.42.0 - 2026-12-25

### Highlights

#### Upgrade notes

- Update your server along with the desktop app: with an older server, Empty trash in the new app deletes nothing and says the server needs an update.

#### Fixes

- A page you moved out of a folder no longer goes to the trash with it when you delete the folder while the move still waits to be sent.
- Empty trash deletes only the items you were shown, not something another owner deletes while you decide.
- Renaming a folder no longer writes over a new name someone else gave it while the dialog was open: you see their name first, and what you typed stays.
- Discard changes checks again just before it's sent that nobody else has started editing the page.
- Pages kept for offline no longer go when their file can't be read for a moment, and the version a waiting change is based on stays until the change is settled.
- Search, query tables, the folder view and link suggestions leave out pages you deleted offline, and show moved and renamed ones where they are now.
- A queued Publish is no longer said to have failed when readers already have the page, or to be cancelled once it may have gone.
- Unpublish and Sort by name wait for a change to the same page or folder that you made offline, instead of being undone when it is sent.
- A rename is kept on the device when the connection drops just before it's saved.
- Share public link… no longer offers to turn on a link that is already on, or copies one that was just turned off: it shows the link only once the server has answered.
- The assistant no longer sends a message to a different AI provider than the one it showed. If an administrator changed the provider, it shows where messages go now first.
- After you decline someone's key with Not them?, an open page it signed goes from the screen at once, and search no longer finds such pages.
- Your agents get new keys when you unlock even if your spaces failed to load just then.
- View in History opens the version you pressed on a page that is unpublished.
- A long paste no longer replaces a code block that someone else made of its place while the paste was being checked.
- Cancel on a comment's reply or edit waits while it is being sent, so the same text can't be sent twice.
- A plugin change that failed, such as Remove, no longer happens later with the next one.
- A page with two broken characters side by side in its raw HTML shows again.

#### UI polish

- The visual editor dims while it checks a long text it was given, when typing in it doesn't go in yet.

#### Maintenance

- The desktop app has a privacy policy, `PRIVACY.md`.

### Changes

#### App

##### Offline changes

- A folder moved on this device into one that another device moved into it no longer stops the tree from showing: a waiting move that would loop shows where the server has its item. (#1539)
- A folder's delete pressed online goes into the queue while a move in its space waits, so the page moved out of it isn't trashed with it. (#1540)
- A folder's delete waits for the moves of pages held back for a live session too. It waits only for moves in its own space, and a page's delete only for that page's own move. (#1572)
- **Sort by name** waits while the folder, or the top of the space, has a change waiting on the device. (#1541)
- **Unpublish…** waits while a Publish of the page waits, and the dialog checks the queue again as it is confirmed. (#1545)
- **Cancel** on a queued Publish is refused once its request may have gone, and works until then. (#1548)
- Before a queued Publish is said not to be published, the app asks the server for it and reads the page's heads. One unpublished or published over since stops with a note. (#1578)
- A rename whose connection drops before its save goes is kept on the device and sent later. (#1538)
- The keeper tells what is kept but can't be read for now from what is missing or damaged, and then deletes nothing. It reads what waiting changes are based on as it writes each space, in the queue's own turn. (#1575)

##### Search

- Search, by words and by meaning, query tables, the folder view, **Linked from** and link suggestions show pages where the tree does with the changes waiting on the device. On the web, a plugin's own index, query and search calls don't yet. (#1589)
- A space listed again in another order no longer makes a new search index. (#1603)

##### Pages and folders

- **Empty trash** names the items shown, up to 25,000 at once, and the server deletes only those. A folder stays if something deleted from it earlier wasn't named. (#1576)
- **Rename…** for a folder compares the name it last showed with the folder's name on Save, and shows a newer one before going over it. (#1579)
- **Discard changes** and **Restore as draft** run their checks again once the save is sealed, just before it is sent. (#1585)
- An address with `?rev=` shows that version to editors of an unpublished page, with **Draft ›** to go back. (#1590)

##### Visual editor

- A long paste, or Markdown dragged from another tab, whose place became code while it was checked goes in as plain text. (#1580)
- While text it was given is checked, the visual editor is dimmed and marked `aria-busy`, and screen readers hear "Page (loading)". An edit made in the text meanwhile is still refused. (#1598)

##### Sharing and keys

- **Share public link…** shows a link only from its own settled answer, with **Try again** when the check fails. (#1581)
- **Share public link…** uploads only the version whose note is on screen, and a comment's **Cancel** is held while it sends. (#1537)
- With a page open on the web, **Not them?** takes text the key signed away at once, and going back to the page doesn't show it. (#1563)
- Search finds nothing a declined key signed. A sealed index from before this is read again once. (#1551, #1565)
- The work that seals new keys to a person's agents starts once the owner work has settled, whether it succeeded or failed. (#1582)

##### Assistant and plugins

- Each AI request names the provider's host the person was shown, and the server refuses it with `ai-changed` when that is no longer the one. Older apps, which send none, are served as before. (#1591)
- A plugin's `saveDraft` is refused while the page has a change waiting on the device, as `saveDrafts` was. (#1544, #1565)
- A failed plugin change is no longer made with the next write of the contacts record. (#1542)

#### Releases and packaging

- The desktop app has a privacy policy, `PRIVACY.md`: what the server can read, what goes to GitHub, Google and sites you clip from, and what stays on the computer. The winget manifest links it as `PrivacyUrl` (#1570).

#### Development

- parse5 8.1.1 in the app, DOMPurify 3.5.2 and Vite 8.3.7. (#1562, #1565)
- The longest integration tests are split into six files over two runners. (#1566)
- The Android job keeps what it compiled between runs, and always makes the app's JavaScript again. (#1567)
- The Mac jobs run after a merge and for a release, not on pull requests. (#1568)
- The Android job runs on a pull request only when it changes the phone app itself. (#1571)
- Two flaky tests, the unpublish race and the clip host's second launch, step by what they wait for. (#1577)

## 0.42.0-beta.1 - 2026-12-25

### Highlights

#### Upgrade notes

- Update your server along with the desktop app: with an older server, Empty trash in the new app deletes nothing and says the server needs an update.

#### Fixes

- A page you moved out of a folder no longer goes to the trash with it when you delete the folder while the move still waits to be sent.
- Empty trash deletes only the items you were shown, not something another owner deletes while you decide.
- Renaming a folder no longer writes over a new name someone else gave it while the dialog was open: you see their name first, and what you typed stays.
- Discard changes checks again just before it's sent that nobody else has started editing the page.
- Pages kept for offline no longer go when their file can't be read for a moment, and the version a waiting change is based on stays until the change is settled.
- Search, query tables, the folder view and link suggestions leave out pages you deleted offline, and show moved and renamed ones where they are now.
- A queued Publish is no longer said to have failed when readers already have the page, or to be cancelled once it may have gone.
- Unpublish and Sort by name wait for a change to the same page or folder that you made offline, instead of being undone when it is sent.
- A rename is kept on the device when the connection drops just before it's saved.
- Share public link… no longer offers to turn on a link that is already on, or copies one that was just turned off: it shows the link only once the server has answered.
- The assistant no longer sends a message to a different AI provider than the one it showed. If an administrator changed the provider, it shows where messages go now first.
- After you decline someone's key with Not them?, an open page it signed goes from the screen at once, and search no longer finds such pages.
- Your agents get new keys when you unlock even if your spaces failed to load just then.
- View in History opens the version you pressed on a page that is unpublished.
- A long paste no longer replaces a code block that someone else made of its place while the paste was being checked.
- Cancel on a comment's reply or edit waits while it is being sent, so the same text can't be sent twice.
- A plugin change that failed, such as Remove, no longer happens later with the next one.
- A page with two broken characters side by side in its raw HTML shows again.

#### UI polish

- The visual editor dims while it checks a long text it was given, when typing in it doesn't go in yet.

#### Maintenance

- The desktop app has a privacy policy, `PRIVACY.md`.

### Changes

#### App

##### Offline changes

- A folder moved on this device into one that another device moved into it no longer stops the tree from showing: a waiting move that would loop shows where the server has its item. (#1539)
- A folder's delete pressed online goes into the queue while a move in its space waits, so the page moved out of it isn't trashed with it. (#1540)
- A folder's delete waits for the moves of pages held back for a live session too. It waits only for moves in its own space, and a page's delete only for that page's own move. (#1572)
- **Sort by name** waits while the folder, or the top of the space, has a change waiting on the device. (#1541)
- **Unpublish…** waits while a Publish of the page waits, and the dialog checks the queue again as it is confirmed. (#1545)
- **Cancel** on a queued Publish is refused once its request may have gone, and works until then. (#1548)
- Before a queued Publish is said not to be published, the app asks the server for it and reads the page's heads. One unpublished or published over since stops with a note. (#1578)
- A rename whose connection drops before its save goes is kept on the device and sent later. (#1538)
- The keeper tells what is kept but can't be read for now from what is missing or damaged, and then deletes nothing. It reads what waiting changes are based on as it writes each space, in the queue's own turn. (#1575)

##### Search

- Search, by words and by meaning, query tables, the folder view, **Linked from** and link suggestions show pages where the tree does with the changes waiting on the device. On the web, a plugin's own index, query and search calls don't yet. (#1589)
- A space listed again in another order no longer makes a new search index. (#1603)

##### Pages and folders

- **Empty trash** names the items shown, up to 25,000 at once, and the server deletes only those. A folder stays if something deleted from it earlier wasn't named. (#1576)
- **Rename…** for a folder compares the name it last showed with the folder's name on Save, and shows a newer one before going over it. (#1579)
- **Discard changes** and **Restore as draft** run their checks again once the save is sealed, just before it is sent. (#1585)
- An address with `?rev=` shows that version to editors of an unpublished page, with **Draft ›** to go back. (#1590)

##### Visual editor

- A long paste, or Markdown dragged from another tab, whose place became code while it was checked goes in as plain text. (#1580)
- While text it was given is checked, the visual editor is dimmed and marked `aria-busy`, and screen readers hear "Page (loading)". An edit made in the text meanwhile is still refused. (#1598)

##### Sharing and keys

- **Share public link…** shows a link only from its own settled answer, with **Try again** when the check fails. (#1581)
- **Share public link…** uploads only the version whose note is on screen, and a comment's **Cancel** is held while it sends. (#1537)
- With a page open on the web, **Not them?** takes text the key signed away at once, and going back to the page doesn't show it. (#1563)
- Search finds nothing a declined key signed. A sealed index from before this is read again once. (#1551, #1565)
- The work that seals new keys to a person's agents starts once the owner work has settled, whether it succeeded or failed. (#1582)

##### Assistant and plugins

- Each AI request names the provider's host the person was shown, and the server refuses it with `ai-changed` when that is no longer the one. Older apps, which send none, are served as before. (#1591)
- A plugin's `saveDraft` is refused while the page has a change waiting on the device, as `saveDrafts` was. (#1544, #1565)
- A failed plugin change is no longer made with the next write of the contacts record. (#1542)

#### Releases and packaging

- The desktop app has a privacy policy, `PRIVACY.md`: what the server can read, what goes to GitHub, Google and sites you clip from, and what stays on the computer. The winget manifest links it as `PrivacyUrl` (#1570).

#### Development

- parse5 8.1.1 in the app, DOMPurify 3.5.2 and Vite 8.3.7. (#1562, #1565)
- The longest integration tests are split into six files over two runners. (#1566)
- The Android job keeps what it compiled between runs, and always makes the app's JavaScript again. (#1567)
- The Mac jobs run after a merge and for a release, not on pull requests. (#1568)
- The Android job runs on a pull request only when it changes the phone app itself. (#1571)
- Two flaky tests, the unpublish race and the clip host's second launch, step by what they wait for. (#1577)

## 0.41.0 - 2026-12-24

### Highlights

#### Fixes

- Files pasted, dropped or uploaded over selected text no longer delete it when every file is refused, and a file pasted into a code block keeps its link.
- In the visual editor, someone else's change no longer moves your cursor, selection or uploading files: around a selected word, between two links side by side, or when they take out your paragraph or all of the page's text. Undo and a waiting paste no longer remove what they put in.
- Two links side by side in someone else's change stay two links in the visual editor.
- Changes waiting to send from offline no longer come back as conflicts with your own saves, and what you typed after pressing Publish no longer makes the publish say the page changed.
- Sending many files from offline waits out the server's upload limit and goes on by itself, instead of stopping for you to try again.
- A page made offline with files keeps them in the space or share it was made in, even if it was moved meanwhile.
- A live page no longer stops the other windows, or puts back the wrong text after the session ends, when a file, rename, restore or change from outside goes in just as someone types or the session stops.
- When the app can't tell your unsaved typing from someone else's after losing a live session, it holds your text for Merge… instead of merging on its own.
- Turning two-factor on or off, or changing your password and signing out your other devices, no longer signs out the tab you did it in.
- Add again in Waiting for you no longer says "Something went wrong" when pressed just as it opens.
- The web clipper no longer writes over or trashes edits another window made to the page it just made, and asks again when the place you chose refuses the page.
- An app whose session was signed out or revoked stops getting tree and comment changes within 15 seconds, even when nothing changes.
- The server no longer crashes when Postgres ends a database session during a transaction.
- In a page's AI chat, a proposal from a tool you stopped no longer turns up under the next reply, where Approve all could apply it, and a message typed while an included page is read stays in the box if that read fails.
- A public link's copy of a page close to its size or file limit no longer fails when its diagrams' images would take it over: the diagrams stay as source.
- Trash opened just as the app comes back online no longer misses a page or folder you deleted while offline.

#### Optimizations

- Taking in someone else's change on a paragraph with thousands of links no longer takes over a second in the visual editor.

#### UI polish

- In Settings → Sign-in, Desktop apps is now Desktop and phone apps, and each app signed in says whether it is a computer or a phone.

#### Maintenance

- The desktop app runs Electron 44.13.3.
- The server runs better-auth 1.7.16, which handles signing in, and Hono 4.13.26.

### Changes

#### App

##### Visual editor

- A file pasted, dropped or uploaded over a selection no longer deletes the selected text first: if every file is refused, the text stays. The source editor's file paste works the same way. (#1051)
- A refused upload no longer keeps its spot, or in the source editor the selected text, until the editor closes, and a non-image file pasted or uploaded into a code block goes in as a link instead of its name only. (#1063)
- A cursor, selection or upload spot between text another person changed on both sides of it stays where it was, instead of falling to the start of their change. (#1064)
- Text another person puts in beside a selected word no longer goes inside it: text both versions have is kept only in whole words. (#1086)
- Two links side by side in a change from outside stay two links, instead of becoming one on the next keystroke in that block. (#1092)
- Taking in a change from outside takes links' ids out in one pass instead of a step per link: a paragraph of 2,000 links against one of 4,000 went from about 1.5 s to about 27 ms locally. (#1113)
- A cursor whose paragraph another person took out goes to the nearest text with any files uploading there, instead of becoming a selection on a rule. (#1114)
- Where a link starts or ends counts as a word end when another's change is widened to word ends, so two links side by side no longer read as one word. (#1149)
- Once another's change leaves the page with no text, a cursor stays between the blocks instead of selecting a rule the next key or paste would replace. (#1150)
- A selection whose text another's change copies becomes a cursor at its start, and Undo or a long paste waiting at a cursor no longer selects a rule or goes into another's text once the page lost its text. (#1211)
- Undoing an upload no longer takes out a paragraph another person put in before it, a selection across a rule whose text another took out no longer leaves the rule selected, and a long paste over the whole page no longer replaces what another put in while it waited. (#1231)

##### Offline changes

- A file uploaded online is kept on the device until the draft that lists it lands, so a draft queued afterwards no longer fails as missing a file. The server accepts the stored bytes again. (#1054)
- A save sent again from the queue keeps the revision ID it first went under, so one that had landed reads as landed instead of a conflict, and files no queued change lists are reclaimed. (#1062)
- A queued draft whose try failed before it went, or whose answer couldn't be read, keeps its ID, so **Try again** no longer meets its own landed save as a conflict. (#1081)
- A queued save sent again after draft retention removed its base lands as itself when the server lists it, instead of stopping as a conflict with the person's own save. (#1104)
- The queue no longer takes a change it failed to read for now as no change, which could lose a publish's recorded ID, stop a publish as changed, or write over what waited. A failed file delete after the last draft lands no longer stops the sending before it says so. (#1106)
- Sending the queue waits out the server's upload rate limit while it uploads a draft's files again, for up to two minutes, instead of stopping the draft. (#1109)
- When a publish's own draft lands, the publish and the change typed after are read before either is written, so that change no longer goes later on its old base. (#1112)
- Queued page creations and their replacements go as they were tried: a replayed creation refused before the replay check, a lost creation answer, and a stale send's failure no longer lose typing, replace another window's queued edit, or stop the replacement. (#1115)
- A stopped publish's draft try that may have landed hands its ID to the change it came from instead of dropping it. (#1118)
- A queued publish whose files pass the server's upload limit ends the send and goes again later by itself, instead of stopping for the person to press **Publish** again. (#1119)
- A publish's draft try whose answer couldn't be read asks the server whether it landed before it stops. (#1147)
- Copies and imports waiting out a rate limit check their two-minute deadline again after each wait, so a device suspended meanwhile no longer goes on past it. (#1148)
- A queued try that lands after its change was discarded and made again changes only what it was sent for, and no longer moves an open editor's base or the replacement onto it. (#1152)
- When a send ends at the upload limit, the deadline is kept beside the queue, so every tab and desktop window waits for it and another sends when it is due. (#1157)
- A queued change goes as it was recorded and on the base it has by then, not once on an older base or with older link choices. (#1158)
- A page made offline with files has them saved only into the region its creation made it in, even after a move into or out of a share. (#1162)
- Tabs without Web Locks, such as on a server reached over plain HTTP, take turns at the queue through a lease, so one can no longer write a stale publish back. (#1167)
- A page creation's recorded try says only as far as it went: one that failed before its request is no longer queued as sent, and retention or its folder stopping as gone no longer loses it or what was typed after. (#1172)
- What was typed after pressing **Publish** offline waits while that publish is stopped, so trying the publish again no longer says the page changed after you pressed Publish. (#1173)
- A publish stopped before its page's change is written or removed is put back if that write then fails, including for ticks saved onto another base. (#1185)
- A publish's draft is sent only while the publish still holds its try, and a try known not to have gone is let go. (#1186)
- A publish pressed again while the earlier one was under way is no longer stopped for the one it replaced. (#1209)
- An offline page's region is recorded before its creation goes, and a folder or move moved out of a gone folder no longer stops as gone. (#1210)
- An editor counts a try the queue recorded as its own only while the queue holds it, so a discarded try's landing shows its conflict. (#1212)
- A send-later wait is never stretched when the clock is set back, on the web and on the phone. (#1213)
- A publish's draft try that may have landed keeps its ID when it stops while the page is out of reach, or when its answer couldn't be read and the listing doesn't have it yet. (#1225)
- **Discard mine and view theirs** no longer removes another window's waiting change it never showed, a reopened editor no longer shows a publish's own landed try as a conflict, and a publish's landed try whose base retention removed lands as itself. (#1230)
- An offline page's region record moves with it at a key rotation, and is no longer lost when a creation's answer comes after another tab's duplicate. (#1232)
- The trash loads again when a delete made offline is sent during its first load, instead of keeping the list read before it. (#1517)

##### Live editing

- Typing in a live page while a change from outside, a restore, a file or a link rename goes in no longer deletes more text than either meant where both took characters out of the same run, such as `xx`. (#1009)
- A live page whose session stops while a change from outside, a restore or a file waits to be sent again no longer sends it afterwards, which stopped the other windows 30 s later. (#1082)
- A file, link rename or change from outside that only deleted text, saved just as its window closed, is now taken in by the other windows instead of leaving them on the old text. (#1094)
- Typing an editor writes just as someone else's change or a copy's arrives is no longer counted as theirs when the app puts typing back after losing the session. (#1097)
- A live page no longer goes on looking live while sending nothing after a status listener fails as the page changes. (#1103)
- A fold placed without a save sends its change and its Saved notice in one request, so a stop between them no longer stops the other windows 30 s later. (#1123)
- A live save that is too large only because of its session state ends the session by one rule, measured on the payload as saved, link table included. (#1124)
- A stop or close while a fold, restore or file change goes in puts back into the document what both meant, and recovery saves that, instead of keeping a double deletion. (#1145)
- A status listener that stops or closes the session as it hears a status no longer hides that status from the listeners after it. (#1153)
- Recovery's base keeps a peer's deletion when this window had taken out the same text too. (#1179)
- What a copy's change takes back while access to the page is in doubt is now put back, sealed alone until access clears. (#1192)
- When recovery's base may count a peer's text after unsaved typing as the person's own, recovery holds the person's text for **Merge…** instead of merging on its own. (#1198)
- Such a doubtful recovery base is kept beside the queue, **Try again** no longer clears a live change's conflict without a merge, and a provisional document held for **Merge…** offline is kept on the device. (#1215)
- A main join's resend after a rate limit checks access again, a fold's notice counted while the fold beneath it is still being counted is no longer dropped, and a rejoin whose messages a snapshot covers no longer merges from its kept base. (#1219)
- A fold another window places on this window's own fold, while that one waits for its answer, is counted on the right base, so its notice is no longer dropped. (#1234)

##### Signing in and sharing

- The rotation notice names the space instead of "A space" when a key rotation lands while the space list is loading. (#1057)
- Turning two-factor on or off, or changing the password and signing out other devices, no longer signs out the tab that did it while its new session's answer is on the way. (#1159)
- **Add again** in **Waiting for you** waits for its owner check before it sends, instead of showing "Something went wrong". (#1160)
- Requests that change the session cookie go one at a time, so a sign-out in another tab or a late session renewal no longer leaves the wrong session signed in, and a queue turn in another tab can no longer write after a sign-out deletes what's kept. (#1214)
- Settings → Sign-in: the **Desktop apps** row is now **Desktop and phone apps**, and each entry reads "Computer, signed in …" or "Phone, signed in …". (#1284)
- A public copy leaves out its query tables, then its diagram images, then both, until it fits the page's size, and keeps diagrams as source when their images would pass the page's file count, instead of failing to go up. (#1437)

##### AI chat

- The page chat refuses a proposal from a tool call that was stopped or has answered, so a late one can't land under the next reply's call, and Stop drops only the cut-short step's proposals. A second message can't be sent while an included page is read, and a failed read no longer puts the sent message back over what was typed meanwhile. (#1424)

#### Desktop

- Signing in: an answer that stops arriving partway reads as the server not being reached, instead of as not a WikiStow server. The sign-in code is now shared with the phone app. (#1022)
- The web clipper no longer writes over, or trashes, another window's edits to the page it just made. (#1085)
- A screenshot finished after a lock stays in the region its page was made in, and a sent clip keeps a link target chosen in another window. (#1121)
- A screenshot's page made again after a lock asks where to go, and the resume's save keeps the clip's link picks. (#1151)
- When the place a clip asked for refuses its page, the clipper asks again instead of ending with "not allowed". (#1217)
- The desktop app no longer drops a replacement session when another cookie changed meanwhile. (#1214)

#### Server

- Change feeds (tree and comment changes) end an idle stream within 15 seconds once its session is signed out, revoked, expired or suspended. (#1052)
- The server keeps running when Postgres ends a session while a transaction runs on it: postgres.js 3.4.9 is patched. (#1090)
- After Postgres ends a session, the next statement on that connection no longer fails with the old error, and a transaction's queued statements settle. (#1154)
- A transaction's rollback settles when its connection's socket errors before it closes. (#1216)
- Creating a page answers a replay of the same creation before its other checks. (#1115)
- Better Auth renews a session only from `GET /api/me`, and no other request sets the session cookie. (#1214)
- `POST /api/desktop/sessions` takes an optional `device` (`computer` or `phone`). A phone's session has the kind `phone` (migration `0056_phone_sessions`), is listed and revoked with desktop sessions, and keeps its kind when a password or two-factor change replaces it. (#1284)
- `GET /api/me/contacts-changes` tells a person's own sessions, about a second after it commits, that their contacts record has a new version (migration `0057_contacts_changes`). (#1457)
- better-auth and its passkey plugin 1.7.16, and Hono 4.13.26. A passkey that didn't check the person is still refused, now by the plugin, with a more general message. (#1533)

#### Releases and packaging

- Electron 44.13.3 (#1229, #1516). The Electron patch workflow files its issue in the next release. (#1229)

#### Development

- Tests check work by counting it, not against wall-clock limits (`docs/testing.md`). (#1196)
- The fold-too-large test keeps its bulk out of the merged body, which fixes a flaky test. (#1197)
- The project board has a named **Phone apps** release for work that doesn't hold up versions. (#1206)
- CI tries a pull request's Mac jobs again when GitHub had no Mac for them, on a Mac of the project's own for the Apple silicon ones. (#1530)
- Live tests that need a closing window's leave lost now lose it on purpose, as Hono 4.13.26 delivers it. (#1555)

#### Phone apps

The phone apps aren't released yet: they ship once their store accounts are ready.

##### Look

- The rounded font and a new tab bar. (#1504)
- The Pages tab shows one space's tree, with a space switcher. (#1507)
- The page screen has a breadcrumb header, and its page bar takes the place of the tabs (#1506), with Lucide icons and a compact Edit (#1509). Actions whose labels don't fit move into the menu. (#1491)
- The Search tab has its field at the top, filter chips and flat rows. (#1505)
- Wide tables in the reader scroll instead of squeezing to the screen. (#1512)
- The icon set for pages, folders and spaces (#1413), with page image icons drawn in the tree and offered In this space (#1471).
- A page's banner and image, folder emoji and colour, and page emoji (#1364), with images uploaded for covers, folders and spaces (#1423) and the space's images offered again in the picker (#1436).
- WikiStow's own icon, in layers on iOS and adaptive on Android. (#1532)

##### Pages and folders

- The Pages tab, with the spaces, shared folders and the tree (#1027), kept on the phone and opened offline (#1028).
- The New tab, with New page, New folder and New page from template. (#1329)
- Rename, Move to, Delete and order from a long press in the tree (#1289), and from the page's menu, with actions for the folder shown (#1335).
- A space's trash, with Restore, Delete for good and Empty. (#1281)
- Filter pages and change marks in the tree, and Search filter hints. (#1370)
- A folder's pages as a table, with columns and cell editing. (#1372)
- Copy to…, and moves across shares and into other spaces (#1362), and moving or copying a whole space (#1389).
- **Yours** or **Theirs** when a folder rename meets someone else's. (#1433)
- Spaces: New space, Personal on first open, Name and look, reorder and delete. (#1361)

##### The page

- A bottom bar and a **…** menu. (#1280)
- The Published / Draft switch and the page's notices (#1293), kept when the other version fails to open (#1408).
- Publish and Unpublish. (#1309)
- Contents, heading links, Linked from and Find on page. (#1320)
- History and Discard changes (#1330), and an older version opened from History (#1429).
- A page's screen follows a move in its own route, notices wait while Pages is hidden, and typed sheets rise above the keyboard on Android. (#1404)
- A screen goes by its own version's refusals only, so Delete and other questions work on a page shown again. (#1464)

##### Reading

- Reading a page (#1031) and editing one with the web app's editors (#1032).
- Query tables, diagrams and property references, in the reader and the editor. (#1297)
- Typed properties, tag searches and Copy code. (#1314)
- A page's file opened or shared from a sheet. (#1333)
- Tasks ticked while reading (#1381), with Undo for what was ticked offline (#1398).
- A link to another page's heading opens at that heading (#1382), and opens the closed section it is in (#1399).
- Page links in property values follow a move into another space. (#1416)
- Comments' Markdown drawn, and pages with a public link marked. (#1414)
- A removed diagram frame's late messages reach nothing, so the frame that replaced it no longer fails. (#1460)

##### Editing

- Unsaved edits kept on a recovery screen. (#1034)
- The editor's format toolbar on the keyboard. (#1035)
- Images and files added from the editor. (#1036)
- Pages made and chosen from links in the editor. (#1038)
- The editor page carries only the editor's words. (#1039)
- **Merge…**, waiting for the editor's work in flight. (#1305)
- The title field, attachments panel, headings, property keys and **Detach to edit…**. (#1353)
- The visual editor offers another page's headings after `[[Page#`. (#1459)
- An editor still opening sees its page go, and recovery keeps pastes, titles and merge edits. (#1455)
- Comments: threads, passages and New comments. (#1340)

##### Offline changes

- Drafts saved on the phone while offline (#1040), edited offline, with a gone page's change saved as new (#1041).
- Keep for offline and the version on the You tab. (#1045)
- Every kind of change made offline is listed. (#1400)
- Deleting a page can drop its unsent changes, editor links follow the queue, and pages made offline are kept. (#1405)
- A share that finds its page already made keeps a stale draft as a conflict, and attaches its files online. (#1451)
- **Open in browser** for a queued conflict. (#1452)

##### Sharing

- What other apps share is saved as a draft on Android (#1047), with its note of files the server took kept across a lock (#1080), and finished when its own page IDs are taken (#1175).
- Share… with people, groups and roles, and Stop sharing. (#1328)
- Members, owners and groups (#1337). Members and Groups say when a space the server refused is gone. (#1483)
- Public links, Publish to another space and copies (#1347), with diagrams drawn into public copies (#1437).
- An image picked for a page, folder or space is kept across Lock when you leave the app. (#1456, #1478)

##### Signing in, vault and keys

- libsodium compiled into the phone app, so unlocking takes a tenth of a second. (#1018)
- Sign-in through the system browser. (#1022)
- Unlocking the vault, remembered behind Face ID or a fingerprint. (#1025)
- Sign-in settings: password, two-factor, passkeys and the apps signed in. (#1284)
- Locks, passphrase and recovery under Vault and keys (#1321), and the vault set up on the phone instead of in the browser (#1410).
- Replace my keys and the review list (#1342), and owner tasks: Give access, Add again, Rotate keys, finishing and confirming (#1359).
- New key versions are sealed to agents at unlock, and a declined key's warning opens Members. (#1388)
- No text or page title checked under keys trusted no more is shown: on an open page (#1454), in the tree, trash and New comments (#1476), in the rest of the app (#1493), and in a copy's refusals (#1499).
- A fresh iOS install starts signed out, with nothing kept. (#1490)

##### You tab

- Name, avatar, email, language and dark palettes. (#1367)
- Import and export, and What's new. (#1374)
- Administration (#1375), with the AI model list in its settings (#1409).
- Agents. (#1377)
- **You** is a short list of setting groups, each with its own screen, and a tap on a picture or diagram opens it larger. (#1528)

##### Search

- The Search tab. (#1043)
- Search by meaning, with the web's model, switched on under You. (#1515)

##### AI assistant

- The page's AI assistant. (#1406)
- Nothing is sent under a provider this phone's own save is replacing, and a sign-out heard while reading links ends the chat. (#1428)

##### Plugins

- Plugins run in sandboxed frames: blocks, inline values and editor toolbar buttons. (#1369)
- Installed, Catalog and This server under You. (#1384)
- Page operations (#1391), commands in the page's menu (#1396), plugin pages (#1397) that open on a tap or as a plugin starts (#1435), and page places and panels in the reader (#1425).
- A plugin's page access, settings and **Off on this phone**, with calls naming their version. (#1427)
- The search view (#1431) follows the query as it is typed (#1465) and keeps its view while the next query draws (#1484).
- Plugin themes, plugin views in the palette shown, and menus styled in shadow roots. (#1446)
- Plugin changes made on other devices are heard, with themes listed with the plugins (#1457), and theme stylesheets read once the listing pages wait for ends (#1482).
- A plugin starts afresh when its page access narrows (#1481), or after access widened and narrowed back (#1496), and a frame takes only the answers for its own load (#1499).
- A plugin's start makes its writes once a session. (#1492)

##### Plugin workshop

- Drafts and preview (#1434); share, proposals, review and Publish (#1443); and the assistant (#1449).
- The preview runs its commands (#1468), and answers a call only for the build it names (#1453).
- Samples refuse a change that isn't text. (#1475)

##### iOS

- The status bar and the editor's zoom are fixed (#1487), and header buttons are padded inside iOS's glass pill (#1514).
- iOS shows the system's tab bar and search, with the page's bar on glass. **New** is between **Pages** and **You**. (#1523)
- iOS's own buttons and menus in the headers. New page and New folder ask for the title or name first, on Android too. (#1525)
- iOS's own menus on a press and hold, and its own sheets. The tree's refresh spinner shows only for a pull, on both systems. (#1531)

##### Development

- The client library's protocol vectors run in a React Native app. (#1015)
- CI builds the Android app and runs its checks on an emulator (#1020), waits before trying the build again and keeps Gradle's downloads (#1058).
- The mobile tests build the transfer fixture without a callback per byte. (#1392)

## 0.41.0-beta.3 - 2026-12-24

### Highlights

#### Fixes

- Trash opened just as the app comes back online no longer misses a page or folder you deleted while offline.

#### Maintenance

- The server runs better-auth 1.7.16, which handles signing in, and Hono 4.13.26.

### Changes

#### App

- The trash loads again when a delete made offline is sent during its first load, instead of keeping the list read before it. (#1517)

#### Server

- better-auth and its passkey plugin 1.7.16, and Hono 4.13.26. A passkey that didn't check the person is still refused, now by the plugin, with a more general message. (#1533)

#### Phone apps

The phone apps aren't released yet: they ship once their store accounts are ready.

- iOS shows the system's tab bar and search, with the page's bar on glass. **New** is between **Pages** and **You**. (#1523)
- iOS's own buttons and menus in the headers. New page and New folder ask for the title or name first, on Android too. (#1525)
- **You** is a short list of setting groups, each with its own screen, and a tap on a picture or diagram opens it larger. (#1528)
- iOS's own menus on a press and hold, and its own sheets. The tree's refresh spinner shows only for a pull, on both systems. (#1531)
- WikiStow's own icon, in layers on iOS and adaptive on Android. (#1532)

#### Development

- CI tries a pull request's Mac jobs again when GitHub had no Mac for them, on a Mac of the project's own for the Apple silicon ones. (#1530)

## 0.41.0-beta.2 - 2026-12-22

### Highlights

#### Fixes

- In a page's AI chat, a proposal from a tool you stopped no longer turns up under the next reply, where Approve all could apply it, and a message typed while an included page is read stays in the box if that read fails.
- A public link's copy of a page close to its size or file limit no longer fails when its diagrams' images would take it over: the diagrams stay as source.

#### UI polish

- In Settings → Sign-in, Desktop apps is now Desktop and phone apps, and each app signed in says whether it is a computer or a phone.

#### Maintenance

- The desktop app runs Electron 44.13.3.

### Changes

#### App

- Settings → Sign-in: the **Desktop apps** row is now **Desktop and phone apps**, and each entry reads "Computer, signed in …" or "Phone, signed in …". (#1284)
- The page chat refuses a proposal from a tool call that was stopped or has answered, so a late one can't land under the next reply's call, and Stop drops only the cut-short step's proposals. A second message can't be sent while an included page is read, and a failed read no longer puts the sent message back over what was typed meanwhile. (#1424)
- A public copy leaves out its query tables, then its diagram images, then both, until it fits the page's size, and keeps diagrams as source when their images would pass the page's file count, instead of failing to go up. (#1437)

#### Server

- `POST /api/desktop/sessions` takes an optional `device` (`computer` or `phone`). A phone's session has the kind `phone` (migration `0056_phone_sessions`), is listed and revoked with desktop sessions, and keeps its kind when a password or two-factor change replaces it. (#1284)
- `GET /api/me/contacts-changes` tells a person's own sessions, about a second after it commits, that their contacts record has a new version (migration `0057_contacts_changes`). (#1457)

#### Releases and packaging

- Electron 44.13.3. (#1516)

#### Phone apps

The phone apps aren't released yet: they ship once their store accounts are ready.

##### Look

- The rounded font and a new tab bar. (#1504)
- The Pages tab shows one space's tree, with a space switcher. (#1507)
- The page screen has a breadcrumb header, and its page bar takes the place of the tabs (#1506), with Lucide icons and a compact Edit (#1509). Actions whose labels don't fit move into the menu. (#1491)
- The Search tab has its field at the top, filter chips and flat rows. (#1505)
- Wide tables in the reader scroll instead of squeezing to the screen. (#1512)
- The icon set for pages, folders and spaces (#1413), with page image icons drawn in the tree and offered In this space (#1471).
- A page's banner and image, folder emoji and colour, and page emoji (#1364), with images uploaded for covers, folders and spaces (#1423) and the space's images offered again in the picker (#1436).

##### Pages and folders

- The New tab, with New page, New folder and New page from template. (#1329)
- Rename, Move to, Delete and order from a long press in the tree (#1289), and from the page's menu, with actions for the folder shown (#1335).
- A space's trash, with Restore, Delete for good and Empty. (#1281)
- Filter pages and change marks in the tree, and Search filter hints. (#1370)
- A folder's pages as a table, with columns and cell editing. (#1372)
- Copy to…, and moves across shares and into other spaces (#1362), and moving or copying a whole space (#1389).
- **Yours** or **Theirs** when a folder rename meets someone else's. (#1433)
- Spaces: New space, Personal on first open, Name and look, reorder and delete. (#1361)

##### The page

- A bottom bar and a **…** menu. (#1280)
- The Published / Draft switch and the page's notices (#1293), kept when the other version fails to open (#1408).
- Publish and Unpublish. (#1309)
- Contents, heading links, Linked from and Find on page. (#1320)
- History and Discard changes (#1330), and an older version opened from History (#1429).
- A page's screen follows a move in its own route, notices wait while Pages is hidden, and typed sheets rise above the keyboard on Android. (#1404)
- A screen goes by its own version's refusals only, so Delete and other questions work on a page shown again. (#1464)

##### Reading

- Query tables, diagrams and property references, in the reader and the editor. (#1297)
- Typed properties, tag searches and Copy code. (#1314)
- A page's file opened or shared from a sheet. (#1333)
- Tasks ticked while reading (#1381), with Undo for what was ticked offline (#1398).
- A link to another page's heading opens at that heading (#1382), and opens the closed section it is in (#1399).
- Page links in property values follow a move into another space. (#1416)
- Comments' Markdown drawn, and pages with a public link marked. (#1414)
- A removed diagram frame's late messages reach nothing, so the frame that replaced it no longer fails. (#1460)

##### Editing

- **Merge…**, waiting for the editor's work in flight. (#1305)
- The title field, attachments panel, headings, property keys and **Detach to edit…**. (#1353)
- The visual editor offers another page's headings after `[[Page#`. (#1459)
- An editor still opening sees its page go, and recovery keeps pastes, titles and merge edits. (#1455)
- Comments: threads, passages and New comments. (#1340)

##### Offline changes

- Every kind of change made offline is listed. (#1400)
- Deleting a page can drop its unsent changes, editor links follow the queue, and pages made offline are kept. (#1405)
- A share that finds its page already made keeps a stale draft as a conflict, and attaches its files online. (#1451)
- **Open in browser** for a queued conflict. (#1452)

##### Sharing

- Share… with people, groups and roles, and Stop sharing. (#1328)
- Members, owners and groups (#1337). Members and Groups say when a space the server refused is gone. (#1483)
- Public links, Publish to another space and copies (#1347), with diagrams drawn into public copies (#1437).
- An image picked for a page, folder or space is kept across Lock when you leave the app. (#1456, #1478)

##### Signing in, vault and keys

- Sign-in settings: password, two-factor, passkeys and the apps signed in. (#1284)
- Locks, passphrase and recovery under Vault and keys (#1321), and the vault set up on the phone instead of in the browser (#1410).
- Replace my keys and the review list (#1342), and owner tasks: Give access, Add again, Rotate keys, finishing and confirming (#1359).
- New key versions are sealed to agents at unlock, and a declined key's warning opens Members. (#1388)
- No text or page title checked under keys trusted no more is shown: on an open page (#1454), in the tree, trash and New comments (#1476), in the rest of the app (#1493), and in a copy's refusals (#1499).
- A fresh iOS install starts signed out, with nothing kept. (#1490)

##### You tab

- Name, avatar, email, language and dark palettes. (#1367)
- Import and export, and What's new. (#1374)
- Administration (#1375), with the AI model list in its settings (#1409).
- Agents. (#1377)

##### Search

- Search by meaning, with the web's model, switched on under You. (#1515)

##### AI assistant

- The page's AI assistant. (#1406)
- Nothing is sent under a provider this phone's own save is replacing, and a sign-out heard while reading links ends the chat. (#1428)

##### Plugins

- Plugins run in sandboxed frames: blocks, inline values and editor toolbar buttons. (#1369)
- Installed, Catalog and This server under You. (#1384)
- Page operations (#1391), commands in the page's menu (#1396), plugin pages (#1397) that open on a tap or as a plugin starts (#1435), and page places and panels in the reader (#1425).
- A plugin's page access, settings and **Off on this phone**, with calls naming their version. (#1427)
- The search view (#1431) follows the query as it is typed (#1465) and keeps its view while the next query draws (#1484).
- Plugin themes, plugin views in the palette shown, and menus styled in shadow roots. (#1446)
- Plugin changes made on other devices are heard, with themes listed with the plugins (#1457), and theme stylesheets read once the listing pages wait for ends (#1482).
- A plugin starts afresh when its page access narrows (#1481), or after access widened and narrowed back (#1496), and a frame takes only the answers for its own load (#1499).
- A plugin's start makes its writes once a session. (#1492)

##### Plugin workshop

- Drafts and preview (#1434); share, proposals, review and Publish (#1443); and the assistant (#1449).
- The preview runs its commands (#1468), and answers a call only for the build it names (#1453).
- Samples refuse a change that isn't text. (#1475)

##### iOS

- The status bar and the editor's zoom are fixed (#1487), and header buttons are padded inside iOS's glass pill (#1514).

##### Development

- The mobile tests build the transfer fixture without a callback per byte. (#1392)

## 0.41.0-beta.1 - 2026-12-15

### Highlights

#### Fixes

- Files pasted, dropped or uploaded over selected text no longer delete it when every file is refused, and a file pasted into a code block keeps its link.
- In the visual editor, someone else's change no longer moves your cursor, selection or uploading files: around a selected word, between two links side by side, or when they take out your paragraph or all of the page's text. Undo and a waiting paste no longer remove what they put in.
- Two links side by side in someone else's change stay two links in the visual editor.
- Changes waiting to send from offline no longer come back as conflicts with your own saves, and what you typed after pressing Publish no longer makes the publish say the page changed.
- Sending many files from offline waits out the server's upload limit and goes on by itself, instead of stopping for you to try again.
- A page made offline with files keeps them in the space or share it was made in, even if it was moved meanwhile.
- A live page no longer stops the other windows, or puts back the wrong text after the session ends, when a file, rename, restore or change from outside goes in just as someone types or the session stops.
- When the app can't tell your unsaved typing from someone else's after losing a live session, it holds your text for Merge… instead of merging on its own.
- Turning two-factor on or off, or changing your password and signing out your other devices, no longer signs out the tab you did it in.
- Add again in Waiting for you no longer says "Something went wrong" when pressed just as it opens.
- The web clipper no longer writes over or trashes edits another window made to the page it just made, and asks again when the place you chose refuses the page.
- An app whose session was signed out or revoked stops getting tree and comment changes within 15 seconds, even when nothing changes.
- The server no longer crashes when Postgres ends a database session during a transaction.

#### Optimizations

- Taking in someone else's change on a paragraph with thousands of links no longer takes over a second in the visual editor.

#### Maintenance

- The desktop app runs Electron 44.12.2.

### Changes

#### App

##### Visual editor

- A file pasted, dropped or uploaded over a selection no longer deletes the selected text first: if every file is refused, the text stays. The source editor's file paste works the same way. (#1051)
- A refused upload no longer keeps its spot, or in the source editor the selected text, until the editor closes, and a non-image file pasted or uploaded into a code block goes in as a link instead of its name only. (#1063)
- A cursor, selection or upload spot between text another person changed on both sides of it stays where it was, instead of falling to the start of their change. (#1064)
- Text another person puts in beside a selected word no longer goes inside it: text both versions have is kept only in whole words. (#1086)
- Two links side by side in a change from outside stay two links, instead of becoming one on the next keystroke in that block. (#1092)
- Taking in a change from outside takes links' ids out in one pass instead of a step per link: a paragraph of 2,000 links against one of 4,000 went from about 1.5 s to about 27 ms locally. (#1113)
- A cursor whose paragraph another person took out goes to the nearest text with any files uploading there, instead of becoming a selection on a rule. (#1114)
- Where a link starts or ends counts as a word end when another's change is widened to word ends, so two links side by side no longer read as one word. (#1149)
- Once another's change leaves the page with no text, a cursor stays between the blocks instead of selecting a rule the next key or paste would replace. (#1150)
- A selection whose text another's change copies becomes a cursor at its start, and Undo or a long paste waiting at a cursor no longer selects a rule or goes into another's text once the page lost its text. (#1211)
- Undoing an upload no longer takes out a paragraph another person put in before it, a selection across a rule whose text another took out no longer leaves the rule selected, and a long paste over the whole page no longer replaces what another put in while it waited. (#1231)

##### Offline changes

- A file uploaded online is kept on the device until the draft that lists it lands, so a draft queued afterwards no longer fails as missing a file. The server accepts the stored bytes again. (#1054)
- A save sent again from the queue keeps the revision ID it first went under, so one that had landed reads as landed instead of a conflict, and files no queued change lists are reclaimed. (#1062)
- A queued draft whose try failed before it went, or whose answer couldn't be read, keeps its ID, so **Try again** no longer meets its own landed save as a conflict. (#1081)
- A queued save sent again after draft retention removed its base lands as itself when the server lists it, instead of stopping as a conflict with the person's own save. (#1104)
- The queue no longer takes a change it failed to read for now as no change, which could lose a publish's recorded ID, stop a publish as changed, or write over what waited. A failed file delete after the last draft lands no longer stops the sending before it says so. (#1106)
- Sending the queue waits out the server's upload rate limit while it uploads a draft's files again, for up to two minutes, instead of stopping the draft. (#1109)
- When a publish's own draft lands, the publish and the change typed after are read before either is written, so that change no longer goes later on its old base. (#1112)
- Queued page creations and their replacements go as they were tried: a replayed creation refused before the replay check, a lost creation answer, and a stale send's failure no longer lose typing, replace another window's queued edit, or stop the replacement. (#1115)
- A stopped publish's draft try that may have landed hands its ID to the change it came from instead of dropping it. (#1118)
- A queued publish whose files pass the server's upload limit ends the send and goes again later by itself, instead of stopping for the person to press **Publish** again. (#1119)
- A publish's draft try whose answer couldn't be read asks the server whether it landed before it stops. (#1147)
- Copies and imports waiting out a rate limit check their two-minute deadline again after each wait, so a device suspended meanwhile no longer goes on past it. (#1148)
- A queued try that lands after its change was discarded and made again changes only what it was sent for, and no longer moves an open editor's base or the replacement onto it. (#1152)
- When a send ends at the upload limit, the deadline is kept beside the queue, so every tab and desktop window waits for it and another sends when it is due. (#1157)
- A queued change goes as it was recorded and on the base it has by then, not once on an older base or with older link choices. (#1158)
- A page made offline with files has them saved only into the region its creation made it in, even after a move into or out of a share. (#1162)
- Tabs without Web Locks, such as on a server reached over plain HTTP, take turns at the queue through a lease, so one can no longer write a stale publish back. (#1167)
- A page creation's recorded try says only as far as it went: one that failed before its request is no longer queued as sent, and retention or its folder stopping as gone no longer loses it or what was typed after. (#1172)
- What was typed after pressing **Publish** offline waits while that publish is stopped, so trying the publish again no longer says the page changed after you pressed Publish. (#1173)
- A publish stopped before its page's change is written or removed is put back if that write then fails, including for ticks saved onto another base. (#1185)
- A publish's draft is sent only while the publish still holds its try, and a try known not to have gone is let go. (#1186)
- A publish pressed again while the earlier one was under way is no longer stopped for the one it replaced. (#1209)
- An offline page's region is recorded before its creation goes, and a folder or move moved out of a gone folder no longer stops as gone. (#1210)
- An editor counts a try the queue recorded as its own only while the queue holds it, so a discarded try's landing shows its conflict. (#1212)
- A send-later wait is never stretched when the clock is set back, on the web and on the phone. (#1213)
- A publish's draft try that may have landed keeps its ID when it stops while the page is out of reach, or when its answer couldn't be read and the listing doesn't have it yet. (#1225)
- **Discard mine and view theirs** no longer removes another window's waiting change it never showed, a reopened editor no longer shows a publish's own landed try as a conflict, and a publish's landed try whose base retention removed lands as itself. (#1230)
- An offline page's region record moves with it at a key rotation, and is no longer lost when a creation's answer comes after another tab's duplicate. (#1232)

##### Live editing

- Typing in a live page while a change from outside, a restore, a file or a link rename goes in no longer deletes more text than either meant where both took characters out of the same run, such as `xx`. (#1009)
- A live page whose session stops while a change from outside, a restore or a file waits to be sent again no longer sends it afterwards, which stopped the other windows 30 s later. (#1082)
- A file, link rename or change from outside that only deleted text, saved just as its window closed, is now taken in by the other windows instead of leaving them on the old text. (#1094)
- Typing an editor writes just as someone else's change or a copy's arrives is no longer counted as theirs when the app puts typing back after losing the session. (#1097)
- A live page no longer goes on looking live while sending nothing after a status listener fails as the page changes. (#1103)
- A fold placed without a save sends its change and its Saved notice in one request, so a stop between them no longer stops the other windows 30 s later. (#1123)
- A live save that is too large only because of its session state ends the session by one rule, measured on the payload as saved, link table included. (#1124)
- A stop or close while a fold, restore or file change goes in puts back into the document what both meant, and recovery saves that, instead of keeping a double deletion. (#1145)
- A status listener that stops or closes the session as it hears a status no longer hides that status from the listeners after it. (#1153)
- Recovery's base keeps a peer's deletion when this window had taken out the same text too. (#1179)
- What a copy's change takes back while access to the page is in doubt is now put back, sealed alone until access clears. (#1192)
- When recovery's base may count a peer's text after unsaved typing as the person's own, recovery holds the person's text for **Merge…** instead of merging on its own. (#1198)
- Such a doubtful recovery base is kept beside the queue, **Try again** no longer clears a live change's conflict without a merge, and a provisional document held for **Merge…** offline is kept on the device. (#1215)
- A main join's resend after a rate limit checks access again, a fold's notice counted while the fold beneath it is still being counted is no longer dropped, and a rejoin whose messages a snapshot covers no longer merges from its kept base. (#1219)
- A fold another window places on this window's own fold, while that one waits for its answer, is counted on the right base, so its notice is no longer dropped. (#1234)

##### Signing in and sharing

- The rotation notice names the space instead of "A space" when a key rotation lands while the space list is loading. (#1057)
- Turning two-factor on or off, or changing the password and signing out other devices, no longer signs out the tab that did it while its new session's answer is on the way. (#1159)
- **Add again** in **Waiting for you** waits for its owner check before it sends, instead of showing "Something went wrong". (#1160)
- Requests that change the session cookie go one at a time, so a sign-out in another tab or a late session renewal no longer leaves the wrong session signed in, and a queue turn in another tab can no longer write after a sign-out deletes what's kept. (#1214)

#### Desktop

- Signing in: an answer that stops arriving partway reads as the server not being reached, instead of as not a WikiStow server. The sign-in code is now shared with the phone app. (#1022)
- The web clipper no longer writes over, or trashes, another window's edits to the page it just made. (#1085)
- A screenshot finished after a lock stays in the region its page was made in, and a sent clip keeps a link target chosen in another window. (#1121)
- A screenshot's page made again after a lock asks where to go, and the resume's save keeps the clip's link picks. (#1151)
- When the place a clip asked for refuses its page, the clipper asks again instead of ending with "not allowed". (#1217)
- The desktop app no longer drops a replacement session when another cookie changed meanwhile. (#1214)

#### Server

- Change feeds (tree and comment changes) end an idle stream within 15 seconds once its session is signed out, revoked, expired or suspended. (#1052)
- The server keeps running when Postgres ends a session while a transaction runs on it: postgres.js 3.4.9 is patched. (#1090)
- After Postgres ends a session, the next statement on that connection no longer fails with the old error, and a transaction's queued statements settle. (#1154)
- A transaction's rollback settles when its connection's socket errors before it closes. (#1216)
- Creating a page answers a replay of the same creation before its other checks. (#1115)
- Better Auth renews a session only from `GET /api/me`, and no other request sets the session cookie. (#1214)

#### Releases and packaging

- Electron 44.12.2. The Electron patch workflow files its issue in the next release. (#1229)

#### Development

- Tests check work by counting it, not against wall-clock limits (`docs/testing.md`). (#1196)
- The fold-too-large test keeps its bulk out of the merged body, which fixes a flaky test. (#1197)
- The project board has a named **Phone apps** release for work that doesn't hold up versions. (#1206)

#### Phone apps

The phone apps aren't released yet: they ship once their store accounts are ready.

- The client library's protocol vectors run in a React Native app. (#1015)
- libsodium compiled into the phone app, so unlocking takes a tenth of a second. (#1018)
- CI builds the Android app and runs its checks on an emulator (#1020), waits before trying the build again and keeps Gradle's downloads (#1058).
- Sign-in through the system browser. (#1022)
- Unlocking the vault, remembered behind Face ID or a fingerprint. (#1025)
- The Pages tab, with the spaces, shared folders and the tree (#1027), kept on the phone and opened offline (#1028).
- Reading a page (#1031) and editing one with the web app's editors (#1032).
- Unsaved edits kept on a recovery screen. (#1034)
- The editor's format toolbar on the keyboard. (#1035)
- Images and files added from the editor. (#1036)
- Pages made and chosen from links in the editor. (#1038)
- The editor page carries only the editor's words. (#1039)
- Drafts saved on the phone while offline (#1040), edited offline, with a gone page's change saved as new (#1041).
- The Search tab. (#1043)
- Keep for offline and the version on the You tab. (#1045)
- What other apps share is saved as a draft on Android (#1047), with its note of files the server took kept across a lock (#1080), and finished when its own page IDs are taken (#1175).

## 0.40.0 - 2026-12-08

### Highlights

#### Fixes

- After Discard changes, Rename says the draft was restored, instead of saying it has changes nobody has published.
- After Discard changes, or a version restored from History, an agent's edit the restore threw away no longer shows as a pending draft in Agent activity or the page's "Draft edited by" note.
- Discard changes and Restore as draft in a live session reach everyone else in it, even when the window that restored closes right after, and put back the restored version's links.
- A link pointed at another page of the same title while offline no longer comes back after a later restore.
- Ticking a task while reading, or renaming a page, no longer fails with "CancelledError" while the space is reloading.

### Changes

#### App

- After **Discard changes**, **Rename…** says the draft was restored and that this app can’t confirm it matches what readers see, instead of saying the draft has unpublished changes. (#991)
- After **Discard changes**, or a version restored from History, an agent's edit the restore threw away no longer shows as a pending draft in the Agent activity card or the page's "Draft edited by" note. An edit the current publication holds still shows as published. An agent that only published someone else's draft no longer shows on the card. (#997)
- A link pointed at another page of the same title while offline no longer comes back after a restore through a live session (Discard changes, or History's Restore as draft), once its save has landed. (#992)
- A task ticked while reading, or a rename, no longer fails with "CancelledError" when the space changes while it is being published. (#994)
- A restore through a live session (Discard changes, or History's Restore as draft) now puts back the publication's link choices even when the restoring window closed before its change reached the others. (#996)
- A restore through a live session now reaches the other windows even when the restoring window closed before its change went out and the restore replaced a link choice or text another window made (#1002), or only deleted text another window typed (#1003).
- A window whose connection to a live session came back just as another window's restore went out, and that window then closed, now takes the restore in as it was sent, instead of folding it in again and leaving the session. (#1005)
- A window that is typing just as another window's restore, never sent because that window closed, goes out of step now waits for the closed window to be listed as gone and takes the restore in, instead of leaving the session and putting its typing back. (#1006)
- A live session no longer stops with "the server served an older version of this page" after a save from outside, when that window had counted another window's fold of a restore whose writer left before its change went out. (#1008)

#### Server

- The server records which agent edits a page's draft and each of its publications hold, as they are saved, published and restored, and fills them in for existing pages when it upgrades. (#997)
- A live session's stream sends what was stored before it opened ahead of anything newer, then a `caughtUp` line to apps that ask with `?marks=1`. (#1005)

#### Development

- The e2e helpers that make a page wait for the New page dialog to close before typing, which fixes a flaky reading-changes test. (#994)

## 0.40.0-beta.1 - 2026-12-07

### Highlights

#### Fixes

- After Discard changes, Rename says the draft was restored, instead of saying it has changes nobody has published.
- After Discard changes, or a version restored from History, an agent's edit the restore threw away no longer shows as a pending draft in Agent activity or the page's "Draft edited by" note.
- Discard changes and Restore as draft in a live session reach everyone else in it, even when the window that restored closes right after, and put back the restored version's links.
- A link pointed at another page of the same title while offline no longer comes back after a later restore.
- Ticking a task while reading, or renaming a page, no longer fails with "CancelledError" while the space is reloading.

### Changes

#### App

- After **Discard changes**, **Rename…** says the draft was restored and that this app can’t confirm it matches what readers see, instead of saying the draft has unpublished changes. (#991)
- After **Discard changes**, or a version restored from History, an agent's edit the restore threw away no longer shows as a pending draft in the Agent activity card or the page's "Draft edited by" note. An edit the current publication holds still shows as published. An agent that only published someone else's draft no longer shows on the card. (#997)
- A link pointed at another page of the same title while offline no longer comes back after a restore through a live session (Discard changes, or History's Restore as draft), once its save has landed. (#992)
- A task ticked while reading, or a rename, no longer fails with "CancelledError" when the space changes while it is being published. (#994)
- A restore through a live session (Discard changes, or History's Restore as draft) now puts back the publication's link choices even when the restoring window closed before its change reached the others. (#996)
- A restore through a live session now reaches the other windows even when the restoring window closed before its change went out and the restore replaced a link choice or text another window made (#1002), or only deleted text another window typed (#1003).
- A window whose connection to a live session came back just as another window's restore went out, and that window then closed, now takes the restore in as it was sent, instead of folding it in again and leaving the session. (#1005)
- A window that is typing just as another window's restore, never sent because that window closed, goes out of step now waits for the closed window to be listed as gone and takes the restore in, instead of leaving the session and putting its typing back. (#1006)
- A live session no longer stops with "the server served an older version of this page" after a save from outside, when that window had counted another window's fold of a restore whose writer left before its change went out. (#1008)

#### Server

- The server records which agent edits a page's draft and each of its publications hold, as they are saved, published and restored, and fills them in for existing pages when it upgrades. (#997)
- A live session's stream sends what was stored before it opened ahead of anything newer, then a `caughtUp` line to apps that ask with `?marks=1`. (#1005)

#### Development

- The e2e helpers that make a page wait for the New page dialog to close before typing, which fixes a flaky reading-changes test. (#994)

## 0.39.0 - 2026-12-07

### Highlights

#### Features

- Discard changes, beside Publish, throws away a draft's changes and puts back the version readers see. It says whose changes go first, and waits while others are editing the page with you.
- WikiStow's emails now come as HTML too, with WikiStow's mark, in a layout that reads well in light and dark mode. Nothing in them loads from a server.
- You get an email when your password is reset or changed, when two-factor sign-in is turned on or off, when new backup codes are made, and when a passkey is added or removed.

#### Fixes

- The Bulleted, Numbered and Checklist buttons make an item of each selected line typed with Shift+Enter, instead of one item holding every line. With the cursor in an alert's first line, they keep the alert and make a list of the lines after it.
- Restore as draft in a live session puts back the restored version's links too, so a link pointed at another page of the same title no longer comes back at the next edit.
- A restore as draft that the server saved after a slow answer no longer says it failed, and one whose answer was lost no longer waits on a stuck server for more than a minute in a live session.
- The Assistant's conversation stays at its end while you drag its message box taller.
- Only your newest password reset link works: asking for another ends the older ones. Reset links are stored only as a hash, and the reset page takes the link out of your browser history.

#### Optimizations

- Opening a vault sends fewer requests: 32 instead of 40 in our measurement, with the sidebar showing in 2.7 s rather than 3.0 s at 360 ms of latency.
- The desktop app and the CLI keep one connection to the server open, over HTTP/2 when the server offers it, instead of opening new connections for each burst of requests.

### Changes

#### App

- **Discard changes** beside Publish throws away a draft's changes and puts back the published version, after saying whose changes go. It waits while others are editing the page with you. (#967)
- After **Discard changes**, the sidebar no longer shows the page with a draft dot, and search, a folder's view and Linked from no longer label it a draft, until someone changes the draft again. The tree listing says so with `?restored=1`; what publishes still reads `draftChanges`. (#981)
- A restore through a live session (Discard changes, or History's Restore as draft) now puts back the publication's link choices, so a link pointed at another page of the same title no longer comes back at the next edit. (#985)
- A discard or a restore as draft whose answer is lost, such as behind a proxy that gives up while the server is still saving, is sent again under the same revision ID before the app says it failed, so a save that lands late no longer shows an error. (#973)
- A restore whose answer was lost now looks again when its first lookup gets no answer, and one through a live session no longer waits on a stuck server past a minute. (#980)
- The Bulleted, Numbered and Checklist buttons (and Ctrl+Alt+7/8/9) make an item of each selected line typed with Shift+Enter, instead of one item holding every line. One undo restores the paragraph. (#962)
- The list buttons and shortcuts at a cursor in an alert's first line keep the alert: its marker stays on its own line and only the lines after it become the list. (#979)
- The Assistant's conversation stays at its end while you drag its message box taller, even when the page is busy. (#959)
- Opening a vault no longer reloads the space list and the space's owners it has just loaded, and asks for a space's keys alongside its tree: 32 requests instead of 40, and the sidebar shows in 2.7 s rather than 3.0 s with 360 ms of latency. A proxy error on home's space-order read no longer marks the app offline. (#974)
- The reset password page removes the link's token from the address bar and browser history once it opens. (#961)

#### Desktop

- The desktop app sends its requests to the server over one long-lived HTTP/2 connection when the server offers HTTP/2, instead of opening a new HTTP/1.1 connection for each burst. (#963)

#### Server

- Password reset links are stored only as a hash of their token, so a copy of the database or a backup can't be used to reset a password. Links sent before the upgrade work until they expire. (#958)
- Only an account's newest password reset link works: asking for another ends the older ones, and a reset ends any that are left. (#961)
- The account's address gets an email when its password is reset or changed, saying when, and what to do if it wasn't them. (#968)
- The account's address is emailed when two-factor sign-in is turned on or off, new backup codes are made, or a passkey is added or removed, with when it happened and what to do if it wasn't them. (#972)
- Emails are sent as HTML as well as plain text, in a layout with WikiStow's mark that reads well in light and dark mode. Nothing in them loads from a server, and a footer names the server and says why the email was sent. (#960)

#### CLI

- The CLI keeps its connection to the server open for a minute between requests, over HTTP/2 when the server offers it. (#963)

#### Development

- The clipper's tests no longer read the fake app's state or log while it's half written. (#966)

## 0.39.0-beta.2 - 2026-12-06

### Highlights

#### Fixes

- After Discard changes, the sidebar no longer shows the page with a draft dot, and search, a folder's view and Linked from no longer label it a draft, until someone changes the draft again.
- Discard changes and Restore as draft in a live session put back the published version's links too, so a link pointed at another page of the same title no longer comes back at the next edit.
- The list buttons with the cursor in an alert's first line keep the alert: its marker stays on its own line, and only the lines after it become the list.
- A discard or restore whose answer was lost no longer gives up at once when the first check gets no answer, and no longer waits on a stuck server for more than a minute in a live session.

### Changes

#### App

- After **Discard changes**, the sidebar no longer shows the page with a draft dot, and search, a folder's view and Linked from no longer label it a draft, until someone changes the draft again. The tree listing says so with `?restored=1`; what publishes still reads `draftChanges`. (#981)
- A restore through a live session (Discard changes, or History's Restore as draft) now puts back the publication's link choices, so a link pointed at another page of the same title no longer comes back at the next edit. (#985)
- A restore whose answer was lost now looks again when its first lookup gets no answer, and one through a live session no longer waits on a stuck server past a minute. (#980)
- The list buttons and shortcuts at a cursor in an alert's first line keep the alert: its marker stays on its own line and only the lines after it become the list. (#979)

## 0.39.0-beta.1 - 2026-12-06

### Highlights

#### Features

- Discard changes, beside Publish, throws away a draft's changes and puts back the version readers see. It says whose changes go first, and waits while others are editing the page with you.
- WikiStow's emails now come as HTML too, with WikiStow's mark, in a layout that reads well in light and dark mode. Nothing in them loads from a server.
- You get an email when your password is reset or changed, when two-factor sign-in is turned on or off, when new backup codes are made, and when a passkey is added or removed.

#### Fixes

- The Bulleted, Numbered and Checklist buttons make an item of each selected line typed with Shift+Enter, instead of one item holding every line.
- The Assistant's conversation stays at its end while you drag its message box taller.
- A discard or a restore as draft that the server saved after a slow answer no longer says it failed.
- Only your newest password reset link works: asking for another ends the older ones. Reset links are stored only as a hash, and the reset page takes the link out of your browser history.

#### Optimizations

- Opening a vault sends fewer requests: 32 instead of 40 in our measurement, with the sidebar showing in 2.7 s rather than 3.0 s at 360 ms of latency.
- The desktop app and the CLI keep one connection to the server open, over HTTP/2 when the server offers it, instead of opening new connections for each burst of requests.

### Changes

#### App

- **Discard changes** beside Publish throws away a draft's changes and puts back the published version, after saying whose changes go. It waits while others are editing the page with you. (#967)
- A discard or a restore as draft whose answer is lost, such as behind a proxy that gives up while the server is still saving, is sent again under the same revision ID before the app says it failed, so a save that lands late no longer shows an error. (#973)
- The Bulleted, Numbered and Checklist buttons (and Ctrl+Alt+7/8/9) make an item of each selected line typed with Shift+Enter, instead of one item holding every line. One undo restores the paragraph. (#962)
- The Assistant's conversation stays at its end while you drag its message box taller, even when the page is busy. (#959)
- Opening a vault no longer reloads the space list and the space's owners it has just loaded, and asks for a space's keys alongside its tree: 32 requests instead of 40, and the sidebar shows in 2.7 s rather than 3.0 s with 360 ms of latency. A proxy error on home's space-order read no longer marks the app offline. (#974)
- The reset password page removes the link's token from the address bar and browser history once it opens. (#961)

#### Desktop

- The desktop app sends its requests to the server over one long-lived HTTP/2 connection when the server offers HTTP/2, instead of opening a new HTTP/1.1 connection for each burst. (#963)

#### Server

- Password reset links are stored only as a hash of their token, so a copy of the database or a backup can't be used to reset a password. Links sent before the upgrade work until they expire. (#958)
- Only an account's newest password reset link works: asking for another ends the older ones, and a reset ends any that are left. (#961)
- The account's address gets an email when its password is reset or changed, saying when, and what to do if it wasn't them. (#968)
- The account's address is emailed when two-factor sign-in is turned on or off, new backup codes are made, or a passkey is added or removed, with when it happened and what to do if it wasn't them. (#972)
- Emails are sent as HTML as well as plain text, in a layout with WikiStow's mark that reads well in light and dark mode. Nothing in them loads from a server, and a footer names the server and says why the email was sent. (#960)

#### CLI

- The CLI keeps its connection to the server open for a minute between requests, over HTTP/2 when the server offers it. (#963)

#### Development

- The clipper's tests no longer read the fake app's state or log while it's half written. (#966)

## 0.38.0 - 2026-12-06

### Highlights

#### Features

- WikiStow is available in ten more languages: Spanish, French, German, Portuguese (Brazil), Italian, Chinese (Simplified), Japanese, Korean, Russian and Norwegian Bokmål. Pick one in Settings → Appearance → Language, or leave it on System to follow your device. They are translated by machine: if you read one well, Help improve it beside the picker says how.

#### Fixes

- Signing out now removes your account from what this device keeps for offline use, even when the app was still reading your account as you signed out, in this tab or another.

### Changes

#### App

- Settings → Appearance has a Language setting, kept with your account. System follows your device. Dates and sort order follow it. (#928)
- The app's frame, command palette, search, sign-in, Administration and error messages are translated. The palette still finds commands by their English names. (#934)
- The sign-in, setup, vault, Administration, Trash, sharing, agents and page screens are translated. (#933)
- Settings, the AI assistant, agents, clipping and What's new are translated. (#936)
- Reading a page is translated: properties, query tables, history, the table of contents, the page's cover pickers, and the move, copy, publish, public link, unpublish, delete and detach dialogs. (#938)
- The page editors, live editing, merging and Find on page are translated. (#939)
- Sharing, keys and the vault, folders and comments are translated. (#935)
- Plugins and the plugin workshop are translated: Settings' Installed, Catalog, This server and Build and test, the approval and plugin dialogs, and the workshop. (#937)
- The ten languages are listed in Settings → Appearance → Language, and System picks one from your device's languages. The agent setup guide's steps, the History button, the counts under What's new's and the property name's search, the reset-password form's checks, and the messages for a lost connection and a library plugin that couldn't be installed are translated too. (#940)
- Signing out deletes the account kept for starting offline even when a read of `/api/me` sent before it answers afterwards. A tab counts the sign-outs it started or heard of, and refuses to keep an answer once the count has moved; sign-out deletes in turn with keeps, so a keep already writing finishes first. (#950)
- Another tab's sign-out stops this tab keeping the account offline too. An answer is kept only while what's kept is still whose it was when the read began, checked in a turn the tabs share (the Web Lock `wikistow-kept-account`). Where `indexedDB.databases()` is missing, the kept store is opened to check rather than taken as empty. (#952)

#### Desktop

- The desktop app's own menus follow the language the app shows. (#928)
- The web clipper shows its text in the browser's language, in any of the app's eleven. (#931)
- The desktop app's own refusals that the web clipper shows, such as “You signed out of WikiStow.”, follow the language the app shows. (#932, #940)

#### Server

- Accounts keep the app's language (`PUT /api/me/language`). (#928)

#### Development

- `node scripts/locales.ts check` checks every translation against English in CI, and `docs/translating.md` says how to improve one. (#928)

## 0.38.0-beta.2 - 2026-12-06

### Highlights

#### Fixes

- Signing out now removes your account from what this device keeps for offline use, even when the app was still reading your account as you signed out, in this tab or another.

### Changes

#### App

- Signing out deletes the account kept for starting offline even when a read of `/api/me` sent before it answers afterwards. A tab counts the sign-outs it started or heard of, and refuses to keep an answer once the count has moved; sign-out deletes in turn with keeps, so a keep already writing finishes first. (#950)
- Another tab's sign-out stops this tab keeping the account offline too. An answer is kept only while what's kept is still whose it was when the read began, checked in a turn the tabs share (the Web Lock `wikistow-kept-account`). Where `indexedDB.databases()` is missing, the kept store is opened to check rather than taken as empty. (#952)

## 0.38.0-beta.1 - 2026-12-05

### Highlights

#### Features

- WikiStow is available in ten more languages: Spanish, French, German, Portuguese (Brazil), Italian, Chinese (Simplified), Japanese, Korean, Russian and Norwegian Bokmål. Pick one in Settings → Appearance → Language, or leave it on System to follow your device. They are translated by machine: if you read one well, Help improve it beside the picker says how.

### Changes

#### App

- Settings → Appearance has a Language setting, kept with your account. System follows your device. Dates and sort order follow it. (#928)
- The app's frame, command palette, search, sign-in, Administration and error messages are translated. The palette still finds commands by their English names. (#934)
- The sign-in, setup, vault, Administration, Trash, sharing, agents and page screens are translated. (#933)
- Settings, the AI assistant, agents, clipping and What's new are translated. (#936)
- Reading a page is translated: properties, query tables, history, the table of contents, the page's cover pickers, and the move, copy, publish, public link, unpublish, delete and detach dialogs. (#938)
- The page editors, live editing, merging and Find on page are translated. (#939)
- Sharing, keys and the vault, folders and comments are translated. (#935)
- Plugins and the plugin workshop are translated: Settings' Installed, Catalog, This server and Build and test, the approval and plugin dialogs, and the workshop. (#937)
- The ten languages are listed in Settings → Appearance → Language, and System picks one from your device's languages. The agent setup guide's steps, the History button, the counts under What's new's and the property name's search, the reset-password form's checks, and the messages for a lost connection and a library plugin that couldn't be installed are translated too. (#940)

#### Desktop

- The desktop app's own menus follow the language the app shows. (#928)
- The web clipper shows its text in the browser's language, in any of the app's eleven. (#931)
- The desktop app's own refusals that the web clipper shows, such as “You signed out of WikiStow.”, follow the language the app shows. (#932, #940)

#### Server

- Accounts keep the app's language (`PUT /api/me/language`). (#928)

#### Development

- `node scripts/locales.ts check` checks every translation against English in CI, and `docs/translating.md` says how to improve one. (#928)

## 0.37.1 - 2026-12-04

### Highlights

#### Maintenance

- The server image is published again: 0.37.0 went out without one. Nothing else changed.

### Changes

#### Releases and packaging

- CI publishes the server image again on pushes to `main` and on release tags. It had skipped since burn-in parts (#861) whenever no web e2e specs changed, so 0.37.0-beta.1 and 0.37.0 have no image. (#914)

#### Development

- What's new's release finder test types a version that no other release's highlights name, so a changelog entry that mentions an older version doesn't break it. (#916)

## 0.37.0 - 2026-12-04

### Highlights

#### Features

- Shift+Enter in the visual editor starts a new line in the same paragraph, list item, quote or alert. It is written as a backslash at the line’s end.
- The Assistant’s replies, in the page chat and the plugin Workshop, show as Markdown: lists, headings, code, tables and links to your pages.
- The Assistant’s and the Workshop’s message box grows as you type, and you can drag its top edge to make it taller. The height is remembered on this device.
- Drag the edge of the sidebar, or of the Assistant’s and Comments’ column, to make it wider or narrower. Double-click the edge to reset it. Each width is remembered on this device.
- The CLI keeps itself up to date when `install.sh` or `install.ps1` installed it. `wikistow update` updates at once, and `WIKISTOW_NO_AUTO_UPDATE` turns the automatic updates off.

#### Fixes

- A table with only a header row no longer gains an empty row when you edit far above it in the visual editor, or when someone else changes the page in a live session.
- Confirming a word with a Japanese, Chinese or Korean input method no longer closes the visual editor’s math field, and in Safari no longer sends the message, opens the top search hit or saves the field.
- An Assistant reply whose stream holds bytes that aren’t valid UTF-8 stops with a network error and keeps the text that arrived before, instead of showing garbled characters.
- A plugin theme or recent palette commands chosen in one tab now show in your other open tabs on this device too.
- A line break at the start of an alert’s body now shows in the reader.
- A line break at the end of a paragraph no longer goes when someone else changes the page in a live session.
- A comment on a passage over a line break is no longer lost when the page has raw HTML, such as a `<details>` block.
- A dialog that’s saving, such as Delete or Rename folder, no longer closes on Escape or a click outside it.
- The “Waiting for you” note no longer goes missing or stays empty when a co-owner replaces their keys.
- The CLI’s `agent enroll --server` refuses an address with a user name or password in it, as the desktop app does, instead of dropping them.

#### UI polish

- Dates, sizes, counts and lists read the same on every screen. The admin pages show dates as “Dec 4, 2026”, attachment sizes over 1 MB show in MB, and lists use a serial comma (“a, b, and c”).

#### Maintenance

- The desktop app runs on Electron 44.12.1.

### Changes

#### App

- Shift+Enter in the visual editor puts a line break in a paragraph, list item, quote or alert, written as a backslash at the line's end; in code it starts a new line, and in a heading or table cell it does nothing. (#890)
- The Assistant's replies, in the page chat and the plugin workshop, show as Markdown: lists, headings, code and tables, with links to your pages by `[[title]]`, and no jumping about while a reply arrives. (#894)
- The Assistant's and the Workshop's message box grows with what you type, and you can drag its top edge (or tap it) to make it taller. The height is remembered on this device. (#883)
- Drag the sidebar or the Assistant's and Comments' column wider or narrower, or focus its edge and use the arrow keys. Double-click the edge to reset. Each width is remembered on this device, and a narrower window squeezes the columns without forgetting it. (#888)
- Dates, sizes, counts and lists read the same on every screen, and in the CLI's size messages. The admin pages show dates as "Dec 4, 2026", and attachments over 1 MB show their size in MB. (#902)
- A plugin theme or a palette command chosen in one tab now shows in the device's other open tabs too. (#900)
- An edit far above a header-only table in the visual editor no longer adds a row to it; a table no edit reached keeps its bytes. (#898)
- In a live session, someone else's change around a header-only table no longer adds a row to it, and a line break just put at a paragraph's end stays when someone else's change comes in. (#906)
- The visual editor's math field stays open on the Enter that ends a Japanese, Chinese or Korean input method's composition. (#895)
- Confirming a word with a Japanese, Chinese or Korean input method in Safari no longer sends the message, opens the top search hit or saves the field. (#856)
- An assistant reply whose stream arrives with bytes that aren't UTF-8 fails as a network error instead of showing garbled characters; the text before them stays. The tree and comment change streams refuse such bytes too, and open again. (#887)
- A line break at the start of an alert's body now shows in the reader, as the visual editor shows it. (#905)
- A comment on a passage over a line break is found again when the page has raw HTML, such as a `<details>` block: `pageHtml` keeps the `\n` after each hard break apart from the next text when it parses raw HTML. (#910)
- A dialog that's saving, such as Delete or Rename folder, no longer closes on Escape or a click outside it, so you always see whether the save worked. (#851)
- The "Waiting for you" note no longer goes missing when a co-owner replaces their keys: it offers to add them again without a reload. (#855)
- The "Waiting for you" note no longer stays empty after its first check fails and an owner who replaced their keys is then followed, and no longer offers **Add again** for an owner whose new key you declined while the note was being worked out. (#882)
- Removing a plugin version in its dialog closes the confirmation as soon as the list shows it gone, instead of after the plugin reloads. (#891)
- A plugin's Page access list names a deeply nested folder by its whole path; before, folders more than 50 levels deep lost their top folders. (#848)

#### Desktop

- The browsers' clipper manifests and installed plugins are moved into place with the same retry the clip helper's file had, so a program reading one on Windows no longer makes the write fail. (#885)

#### CLI

- The CLI updates itself when `install.sh` or `install.ps1` installed it. About once a day a command starts an update in the background: it takes the newest release on its channel, checks it against `SHA256SUMS` and runs it before putting it in place, and the command neither waits for it nor prints anything about it. `wikistow update` updates at once. Copies from the AUR or run on Node.js don't update themselves. Set `WIKISTOW_NO_AUTO_UPDATE` to update only when you ask; it never runs in CI. On Windows, `install.ps1` and the updates now replace a `wikistow.exe` that is running, such as an MCP server. (#834)
- `agent enroll --server` refuses an address that holds a user name or password, as the desktop app does, instead of dropping them silently. (#880)
- `plugin catalog --download` follows redirects only to https addresses, at most five, as servers do when they follow the catalog. (#846)

#### Releases and packaging

- Electron 44.12.1, from 44.12.0.
- The project has a landing page at `https://skint007.github.io/wikistow/`, from `landing/`, published on GitHub Pages beside the apt and dnf repositories. A change to the page on `main` publishes without a release: `packages.yml`, given no version, keeps the repositories as served (`scripts/published-repos.sh`), signs nothing, and adds the page (`scripts/landing-page.sh`). Every run now stops unless its version is still the newest stable release, so a run for an older release no longer puts it back on the site. (#832)

#### Development

- A test policy: CI retries a failed browser test once and reports a test that passes only on retry as flaky, with an issue for each on main. A pull request's new or changed web e2e specs run five times before merging (`docs/testing.md`). (#852)
- CI's burn-in splits the changed web e2e specs into parts of up to five, each on its own runner and server, so a pull request that changes many specs finishes in time. (#861)
- Web e2e specs run two at a time on each CI shard, cutting the shards' test time by 20–40%. The first administrator is made once, in global setup. (#893)
- E2E tests make their people with vaults from Node through the client library, at the real key cost, and open them already unlocked; only the sign-up journey test goes through the setup screens. (#859)
- e2e pages say OK to the "replaced their keys" notice wherever it opens; `keepFollowNotice(page)` keeps it for a test that looks at it. (#855)
- The plugin e2e specs upload their plugins under IDs and names of their own each time, so they pass when run again on the same server. (#862)
- Removed e2e tests that repeated ui-browser, unit and integration tests, keeping one smoke test of the app's wiring for Settings, search and the catalog, and moved what only they checked into lower-level tests. (#863)
- Test helpers that were copied into spec and test files now live in the shared e2e, server and ui test helpers. (#864)
- Tests in the app and server packages wait for what they check, or a fake clock, instead of sleeping; the waits left say why. (#896)
- Web e2e specs wait for what the user sees instead of fixed sleeps; the waits left say why. (#897)
- The offline rename e2e test opens a folder before it goes offline. (#904)
- The Mac app's start-up test allows for CI's overloaded Intel Macs, and records how long each launch took. (#907)
- The tree and comment change streams share one change-feed module on the server. (#847)
- The web clipper's message schemas and limits are defined once, in `@wikistow/contracts`, and the extension and the app use the same screenshot limit. (#853)
- Single-use links (account setup, email change, desktop sign-in codes and invitations) are minted and taken in one place, with their stored formats unchanged. (#884)
- The plugin library, the catalog and the changelog check compare versions with the shared version module, so a prerelease sorts as the app and CLI updates sort it. (#881)
- Autosave, ticks made while reading, and keeping the search indexes now share one pacing module, and their tests run on a fake clock. (#886)
- The desktop app and the CLI check a server address with one shared `serverOrigin` in `@wikistow/contracts`. (#880)
- The desktop app writes its small files through one kept-file module. (#885)
- Every JSON-lines stream in the client library is read by one `jsonLines` reader. (#887)
- Device values kept in `localStorage` go through one `keptValue` helper that hears other tabs. (#900)

## 0.37.0-beta.1 - 2026-12-04

### Highlights

#### Features

- Shift+Enter in the visual editor starts a new line in the same paragraph, list item, quote or alert. It is written as a backslash at the line’s end.
- The Assistant’s replies, in the page chat and the plugin Workshop, show as Markdown: lists, headings, code, tables and links to your pages.
- The Assistant’s and the Workshop’s message box grows as you type, and you can drag its top edge to make it taller. The height is remembered on this device.
- Drag the edge of the sidebar, or of the Assistant’s and Comments’ column, to make it wider or narrower. Double-click the edge to reset it. Each width is remembered on this device.
- The CLI keeps itself up to date when `install.sh` or `install.ps1` installed it. `wikistow update` updates at once, and `WIKISTOW_NO_AUTO_UPDATE` turns the automatic updates off.

#### Fixes

- A table with only a header row no longer gains an empty row when you edit far above it in the visual editor, or when someone else changes the page in a live session.
- Confirming a word with a Japanese, Chinese or Korean input method no longer closes the visual editor’s math field, and in Safari no longer sends the message, opens the top search hit or saves the field.
- An Assistant reply whose stream holds bytes that aren’t valid UTF-8 stops with a network error and keeps the text that arrived before, instead of showing garbled characters.
- A plugin theme or recent palette commands chosen in one tab now show in your other open tabs on this device too.
- A line break at the start of an alert’s body now shows in the reader.
- A line break at the end of a paragraph no longer goes when someone else changes the page in a live session.
- A comment on a passage over a line break is no longer lost when the page has raw HTML, such as a `<details>` block.
- A dialog that’s saving, such as Delete or Rename folder, no longer closes on Escape or a click outside it.
- The “Waiting for you” note no longer goes missing or stays empty when a co-owner replaces their keys.
- The CLI’s `agent enroll --server` refuses an address with a user name or password in it, as the desktop app does, instead of dropping them.

#### UI polish

- Dates, sizes, counts and lists read the same on every screen. The admin pages show dates as “Dec 4, 2026”, attachment sizes over 1 MB show in MB, and lists use a serial comma (“a, b, and c”).

#### Maintenance

- The desktop app runs on Electron 44.12.1.

### Changes

#### App

- Shift+Enter in the visual editor puts a line break in a paragraph, list item, quote or alert, written as a backslash at the line's end; in code it starts a new line, and in a heading or table cell it does nothing. (#890)
- The Assistant's replies, in the page chat and the plugin workshop, show as Markdown: lists, headings, code and tables, with links to your pages by `[[title]]`, and no jumping about while a reply arrives. (#894)
- The Assistant's and the Workshop's message box grows with what you type, and you can drag its top edge (or tap it) to make it taller. The height is remembered on this device. (#883)
- Drag the sidebar or the Assistant's and Comments' column wider or narrower, or focus its edge and use the arrow keys. Double-click the edge to reset. Each width is remembered on this device, and a narrower window squeezes the columns without forgetting it. (#888)
- Dates, sizes, counts and lists read the same on every screen, and in the CLI's size messages. The admin pages show dates as "Dec 4, 2026", and attachments over 1 MB show their size in MB. (#902)
- A plugin theme or a palette command chosen in one tab now shows in the device's other open tabs too. (#900)
- An edit far above a header-only table in the visual editor no longer adds a row to it; a table no edit reached keeps its bytes. (#898)
- In a live session, someone else's change around a header-only table no longer adds a row to it, and a line break just put at a paragraph's end stays when someone else's change comes in. (#906)
- The visual editor's math field stays open on the Enter that ends a Japanese, Chinese or Korean input method's composition. (#895)
- Confirming a word with a Japanese, Chinese or Korean input method in Safari no longer sends the message, opens the top search hit or saves the field. (#856)
- An assistant reply whose stream arrives with bytes that aren't UTF-8 fails as a network error instead of showing garbled characters; the text before them stays. The tree and comment change streams refuse such bytes too, and open again. (#887)
- A line break at the start of an alert's body now shows in the reader, as the visual editor shows it. (#905)
- A comment on a passage over a line break is found again when the page has raw HTML, such as a `<details>` block: `pageHtml` keeps the `\n` after each hard break apart from the next text when it parses raw HTML. (#910)
- A dialog that's saving, such as Delete or Rename folder, no longer closes on Escape or a click outside it, so you always see whether the save worked. (#851)
- The "Waiting for you" note no longer goes missing when a co-owner replaces their keys: it offers to add them again without a reload. (#855)
- The "Waiting for you" note no longer stays empty after its first check fails and an owner who replaced their keys is then followed, and no longer offers **Add again** for an owner whose new key you declined while the note was being worked out. (#882)
- Removing a plugin version in its dialog closes the confirmation as soon as the list shows it gone, instead of after the plugin reloads. (#891)
- A plugin's Page access list names a deeply nested folder by its whole path; before, folders more than 50 levels deep lost their top folders. (#848)

#### Desktop

- The browsers' clipper manifests and installed plugins are moved into place with the same retry the clip helper's file had, so a program reading one on Windows no longer makes the write fail. (#885)

#### CLI

- The CLI updates itself when `install.sh` or `install.ps1` installed it. About once a day a command starts an update in the background: it takes the newest release on its channel, checks it against `SHA256SUMS` and runs it before putting it in place, and the command neither waits for it nor prints anything about it. `wikistow update` updates at once. Copies from the AUR or run on Node.js don't update themselves. Set `WIKISTOW_NO_AUTO_UPDATE` to update only when you ask; it never runs in CI. On Windows, `install.ps1` and the updates now replace a `wikistow.exe` that is running, such as an MCP server. (#834)
- `agent enroll --server` refuses an address that holds a user name or password, as the desktop app does, instead of dropping them silently. (#880)
- `plugin catalog --download` follows redirects only to https addresses, at most five, as servers do when they follow the catalog. (#846)

#### Releases and packaging

- Electron 44.12.1, from 44.12.0.
- The project has a landing page at `https://skint007.github.io/wikistow/`, from `landing/`, published on GitHub Pages beside the apt and dnf repositories. A change to the page on `main` publishes without a release: `packages.yml`, given no version, keeps the repositories as served (`scripts/published-repos.sh`), signs nothing, and adds the page (`scripts/landing-page.sh`). Every run now stops unless its version is still the newest stable release, so a run for an older release no longer puts it back on the site. (#832)

#### Development

- A test policy: CI retries a failed browser test once and reports a test that passes only on retry as flaky, with an issue for each on main. A pull request's new or changed web e2e specs run five times before merging (`docs/testing.md`). (#852)
- CI's burn-in splits the changed web e2e specs into parts of up to five, each on its own runner and server, so a pull request that changes many specs finishes in time. (#861)
- Web e2e specs run two at a time on each CI shard, cutting the shards' test time by 20–40%. The first administrator is made once, in global setup. (#893)
- E2E tests make their people with vaults from Node through the client library, at the real key cost, and open them already unlocked; only the sign-up journey test goes through the setup screens. (#859)
- e2e pages say OK to the "replaced their keys" notice wherever it opens; `keepFollowNotice(page)` keeps it for a test that looks at it. (#855)
- The plugin e2e specs upload their plugins under IDs and names of their own each time, so they pass when run again on the same server. (#862)
- Removed e2e tests that repeated ui-browser, unit and integration tests, keeping one smoke test of the app's wiring for Settings, search and the catalog, and moved what only they checked into lower-level tests. (#863)
- Test helpers that were copied into spec and test files now live in the shared e2e, server and ui test helpers. (#864)
- Tests in the app and server packages wait for what they check, or a fake clock, instead of sleeping; the waits left say why. (#896)
- Web e2e specs wait for what the user sees instead of fixed sleeps; the waits left say why. (#897)
- The offline rename e2e test opens a folder before it goes offline. (#904)
- The Mac app's start-up test allows for CI's overloaded Intel Macs, and records how long each launch took. (#907)
- The tree and comment change streams share one change-feed module on the server. (#847)
- The web clipper's message schemas and limits are defined once, in `@wikistow/contracts`, and the extension and the app use the same screenshot limit. (#853)
- Single-use links (account setup, email change, desktop sign-in codes and invitations) are minted and taken in one place, with their stored formats unchanged. (#884)
- The plugin library, the catalog and the changelog check compare versions with the shared version module, so a prerelease sorts as the app and CLI updates sort it. (#881)
- Autosave, ticks made while reading, and keeping the search indexes now share one pacing module, and their tests run on a fake clock. (#886)
- The desktop app and the CLI check a server address with one shared `serverOrigin` in `@wikistow/contracts`. (#880)
- The desktop app writes its small files through one kept-file module. (#885)
- Every JSON-lines stream in the client library is read by one `jsonLines` reader. (#887)
- Device values kept in `localStorage` go through one `keptValue` helper that hears other tabs. (#900)

## 0.36.0 - 2026-12-02

### Highlights

#### Features

- On Windows, install the desktop app with `winget install WikiStow.WikiStow`, and update it with `winget upgrade`.
- Change your vault passphrase in Settings → Vault and keys → Passphrase. Your keys and recovery key stay the same, and your other devices are signed out.
- Password and passphrase fields have an eye button that shows what you typed, so a long passphrase can be checked before you send it. Ctrl+Shift+Space in the field does the same. It hides again when the form is sent.
- Rename a page with **Rename…** in its menu, in the sidebar or on the page, as you rename a folder. It publishes the page so readers see the new title, unless its draft has changes nobody has published, it isn’t published yet, or it has a public link: then the new title goes into the draft, and the dialog says so first. Links to the page keep leading to it, and it works offline too.
- Make and reshape tables in the visual editor. **Insert table** in the toolbar asks for a size on a grid. While the cursor is in a table, a bar over it adds, moves and deletes rows and columns, aligns a column left, centre or right, and deletes the table. Tab moves to the next cell, and Tab in the last cell adds a row.

#### Fixes

- A page someone else changes, such as a shopping list they tick, now shows the change within a few seconds for everyone who has it open, without leaving the page. You stay where you were reading, and what you ticked yourself stays ticked. With the draft open, you're told someone else saved a newer version.

#### Maintenance

- The desktop app runs on Electron 44.12.0.

### Changes

#### App

- The open page loads its info again when its space's tree lists it with other heads or permissions, or no longer lists it, after a flush of the person's own ticks settles (`useOpenPageFollows`). A load that fails shows nothing unless the page is gone or no longer theirs, which says so as opening it would, and is tried again after a pause. The latest publication's view stays mounted as newer versions replace it, with what's selected and the place being read kept (`page/keep-selection.ts`), comments and ticks name the version on screen while a newer one opens, Publish to another space and Unpublish act on the version on screen when they opened, or one the person's own ticks published from it. A newer version that fails to open leaves the one before showing, and is tried again, as is a tree that fails to load. The draft view follows the heads only, keeping a load only while the person can still edit, so access taken away, a page moved to the trash or a server error doesn't close an editor with unsaved text; a draft opened only because the page has no publication yet doesn't follow, as its first publication would turn it to the reading view. (#824)
- Settings → Vault and keys → Passphrase changes the vault passphrase after a recent sign-in, with the same checks as vault setup. It keeps the keys and the recovery key, turns off a remembered unlock in this browser, and says so. A vault changed meanwhile on another device gets a clear message and changes nothing. (#823)
- Every password and passphrase field, from sign-in and vault unlock to Replace my keys and the admin page's secrets, has a button at its end to show and hide the text. Each field starts hidden, shows on its own, and keeps its `autocomplete` while shown. (#821)
- **Rename…** in a page’s sidebar menu and its **Page actions** menu, for editors who can publish it: a draft with the new title alone, published where nothing else would go out with it. In the draft view it changes the title in the editor, the live session’s too; offline it waits on the device as a draft and its publish. (#822)
- The visual editor makes and reshapes tables. **Insert table**, after the attachment control, opens a grid of up to 8 columns by 8 rows; pointing at a cell or moving with the arrow keys shows the size, and a click, Enter or Space puts the table in at the cursor, with a header row above those rows and the cursor in its first cell. It isn't offered in a table, in code or over a block selected whole. While the cursor is in a table and the editor has the focus, a small bar over the table (`role="toolbar"`, "Table") has a **Row** menu (insert above or below, move up or down, delete), a **Column** menu (insert left or right, move left or right, delete), **Align** (left, centre, right or none, for every column the selection is in) and **Delete table**. What can't apply is greyed out: nothing goes above, in place of or away from the header row, and the last row under it and the last column stay. Ctrl+F9 (Cmd+F9 on a Mac) in a table moves to its bar, Escape goes back, and each change puts the focus back in the text. Tab and Shift+Tab move between cells, and Tab in the last cell adds a row and goes to it. Each change is written as a GFM pipe table the write-time guard takes, and a table nobody changed is written as it was. In a live session, one person's change to a table and another's typing in it both go in, and a bar menu open as someone else changes its table closes, so it never acts on a row or column it wasn't opened on; two people changing the same table's rows or columns at once, or one doing so as another types in it, can mix its Markdown, as two people editing one line of the source can. (#826)

#### CLI

- `page rename PAGE_ID --title TITLE` saves a draft with a page’s new title and nothing else changed, with `--json` and `--idempotency-key`; `page publish` then shows it to readers. (#822)

#### Server

- `PUT /api/vault`, a passphrase change, ends the account's other sessions in the same transaction, as a password change does, and marks the account so a desktop sign-in approved before it is refused. Recovery's new passphrase goes through it too. (#823)

#### Releases and packaging

- Electron 44.12.0, from 44.11.6.
- Each stable release sends the Windows installers to winget as `WikiStow.WikiStow`: `.github/workflows/winget.yml` fills in the manifests in `apps/desktop/packaging/winget` and opens the pull request on `microsoft/winget-pkgs` from a fork, with the `winget` environment's token. Without it, it warns and sends nothing. The installer now ignores `/D`, which `winget install --location` passes, since each install deletes every top-level file of its folder. (#808)

#### Development

- Vite+ 1.5.1, from 1.3.0, which fixes advisories GHSA-5qr3-w62x-jmwx and GHSA-p79r-mf8q-r78h about the package manager `vp` downloads and the registry version it reads. The plugin SDK's `vite-plus` peer now asks for 1.5.1 too, so the lockfile no longer keeps 1.3.0 for `oxlint` and `oxfmt`. (#811, #815)
- cross-spawn 7.1.2 and node-forge 1.4.4 in the lockfile, for Dependabot alerts 102 and 103. Both come only from development tools: the MCP client the CLI's tests use, and `web-ext`. (#827)
- The README and the guides it links (desktop, operations, releasing, the clipper's, the plugin SDK's and the test instance's) are rewritten to be easier to scan. (#810, #814)

## 0.36.0-beta.1 - 2026-12-02

### Highlights

#### Features

- On Windows, install the desktop app with `winget install WikiStow.WikiStow`, and update it with `winget upgrade`.
- Change your vault passphrase in Settings → Vault and keys → Passphrase. Your keys and recovery key stay the same, and your other devices are signed out.
- Password and passphrase fields have an eye button that shows what you typed, so a long passphrase can be checked before you send it. Ctrl+Shift+Space in the field does the same. It hides again when the form is sent.
- Rename a page with **Rename…** in its menu, in the sidebar or on the page, as you rename a folder. It publishes the page so readers see the new title, unless its draft has changes nobody has published, it isn’t published yet, or it has a public link: then the new title goes into the draft, and the dialog says so first. Links to the page keep leading to it, and it works offline too.
- Make and reshape tables in the visual editor. **Insert table** in the toolbar asks for a size on a grid. While the cursor is in a table, a bar over it adds, moves and deletes rows and columns, aligns a column left, centre or right, and deletes the table. Tab moves to the next cell, and Tab in the last cell adds a row.

#### Fixes

- A page someone else changes, such as a shopping list they tick, now shows the change within a few seconds for everyone who has it open, without leaving the page. You stay where you were reading, and what you ticked yourself stays ticked. With the draft open, you're told someone else saved a newer version.

#### Maintenance

- The desktop app runs on Electron 44.12.0.

### Changes

#### App

- The open page loads its info again when its space's tree lists it with other heads or permissions, or no longer lists it, after a flush of the person's own ticks settles (`useOpenPageFollows`). A load that fails shows nothing unless the page is gone or no longer theirs, which says so as opening it would, and is tried again after a pause. The latest publication's view stays mounted as newer versions replace it, with what's selected and the place being read kept (`page/keep-selection.ts`), comments and ticks name the version on screen while a newer one opens, Publish to another space and Unpublish act on the version on screen when they opened, or one the person's own ticks published from it. A newer version that fails to open leaves the one before showing, and is tried again, as is a tree that fails to load. The draft view follows the heads only, keeping a load only while the person can still edit, so access taken away, a page moved to the trash or a server error doesn't close an editor with unsaved text; a draft opened only because the page has no publication yet doesn't follow, as its first publication would turn it to the reading view. (#824)
- Settings → Vault and keys → Passphrase changes the vault passphrase after a recent sign-in, with the same checks as vault setup. It keeps the keys and the recovery key, turns off a remembered unlock in this browser, and says so. A vault changed meanwhile on another device gets a clear message and changes nothing. (#823)
- Every password and passphrase field, from sign-in and vault unlock to Replace my keys and the admin page's secrets, has a button at its end to show and hide the text. Each field starts hidden, shows on its own, and keeps its `autocomplete` while shown. (#821)
- **Rename…** in a page’s sidebar menu and its **Page actions** menu, for editors who can publish it: a draft with the new title alone, published where nothing else would go out with it. In the draft view it changes the title in the editor, the live session’s too; offline it waits on the device as a draft and its publish. (#822)
- The visual editor makes and reshapes tables. **Insert table**, after the attachment control, opens a grid of up to 8 columns by 8 rows; pointing at a cell or moving with the arrow keys shows the size, and a click, Enter or Space puts the table in at the cursor, with a header row above those rows and the cursor in its first cell. It isn't offered in a table, in code or over a block selected whole. While the cursor is in a table and the editor has the focus, a small bar over the table (`role="toolbar"`, "Table") has a **Row** menu (insert above or below, move up or down, delete), a **Column** menu (insert left or right, move left or right, delete), **Align** (left, centre, right or none, for every column the selection is in) and **Delete table**. What can't apply is greyed out: nothing goes above, in place of or away from the header row, and the last row under it and the last column stay. Ctrl+F9 (Cmd+F9 on a Mac) in a table moves to its bar, Escape goes back, and each change puts the focus back in the text. Tab and Shift+Tab move between cells, and Tab in the last cell adds a row and goes to it. Each change is written as a GFM pipe table the write-time guard takes, and a table nobody changed is written as it was. In a live session, one person's change to a table and another's typing in it both go in, and a bar menu open as someone else changes its table closes, so it never acts on a row or column it wasn't opened on; two people changing the same table's rows or columns at once, or one doing so as another types in it, can mix its Markdown, as two people editing one line of the source can. (#826)

#### CLI

- `page rename PAGE_ID --title TITLE` saves a draft with a page’s new title and nothing else changed, with `--json` and `--idempotency-key`; `page publish` then shows it to readers. (#822)

#### Server

- `PUT /api/vault`, a passphrase change, ends the account's other sessions in the same transaction, as a password change does, and marks the account so a desktop sign-in approved before it is refused. Recovery's new passphrase goes through it too. (#823)

#### Releases and packaging

- Electron 44.12.0, from 44.11.6.
- Each stable release sends the Windows installers to winget as `WikiStow.WikiStow`: `.github/workflows/winget.yml` fills in the manifests in `apps/desktop/packaging/winget` and opens the pull request on `microsoft/winget-pkgs` from a fork, with the `winget` environment's token. Without it, it warns and sends nothing. The installer now ignores `/D`, which `winget install --location` passes, since each install deletes every top-level file of its folder. (#808)

#### Development

- Vite+ 1.5.1, from 1.3.0, which fixes advisories GHSA-5qr3-w62x-jmwx and GHSA-p79r-mf8q-r78h about the package manager `vp` downloads and the registry version it reads. The plugin SDK's `vite-plus` peer now asks for 1.5.1 too, so the lockfile no longer keeps 1.3.0 for `oxlint` and `oxfmt`. (#811, #815)
- cross-spawn 7.1.2 and node-forge 1.4.4 in the lockfile, for Dependabot alerts 102 and 103. Both come only from development tools: the MCP client the CLI's tests use, and `web-ext`. (#827)
- The README and the guides it links (desktop, operations, releasing, the clipper's, the plugin SDK's and the test instance's) are rewritten to be easier to scan. (#810, #814)

## 0.35.0 - 2026-11-30

### Highlights

#### Features

- Settings now lists its sections on the left and shows one at a time. Security is split into Sign-in, and Vault and keys. Keep for offline and Search by meaning moved from Pages to Offline and search. Plugins are four entries in the same list: Installed, Catalog, This server, and Build and test.
- Settings → Catalog shows the public plugin catalog as a grid of small cards: each plugin’s name, author, when it was last updated and what it does. Search it, narrow it by kind or to what works on your device, and sort it by date or name. A card opens the plugin in a dialog, where you install it.
- Settings has a search box above its sections. Type a few letters, such as "pass", to list the settings that match, each with its section, then choose one to go to it.
- Installed plugins are now one plain list, with updates and anything that needs you above it. Click a plugin for a page of its own: where it runs, its pages, shortcuts and settings, and what it takes over.
- Settings → This server lists only the plugins people on your server uploaded, and is where you upload one and choose who sees yours. Settings → Build and test has the plugin workshop, loading a plugin from a folder, and a button that restarts without plugins. They replace the Plugins page, whose links lead to the new places.

#### Fixes

- When the server sends the start of an answer and then nothing more, the app now gives up after 10 seconds and goes offline, as it does for a server that doesn't answer at all, instead of waiting until you reload. A large answer on a slow connection still takes as long as it needs.
- Opening an invitation, and choosing someone to share with by email, now give up after a few seconds when the server doesn't answer, instead of waiting a minute or more.

### Changes

#### App

- Settings is two panes (#791): a sidebar of sections under You, This app and Plugins, and the one section shown, each at an address of its own (`/settings/vault`). On a phone the list is the first screen, and a section shows alone with a link back. Security became **Sign-in** (Password, Two-factor sign-in, Passkeys, Desktop apps) and **Vault and keys** (Lock when idle, Remember unlock, Replace my keys, People who replaced their keys, now behind **Review**); **Offline and search** took Keep for offline and Search by meaning from Pages. A row is its name, one line of state and its control: the fuller explanation is in its form or dialog, or behind an info button beside the name where the control acts at once. A heading, "On this browser" or "On this computer", over a card replaces the pill on each row. The sidebar's Installed, Catalog and This server count their plugins once the vault is open, with a dot on Installed when a plugin needs attention. Old links (`/settings#appearance`, `/settings#password`, `/settings/plugins`) still land. (#796)
- Settings → **Catalog** has a page of its own (#794): only the public plugin catalog's plugins, as a grid of small cards, each one button with the plugin's name, a badge when you installed it (**Installed**, **Update** when a newer version waits, **Needs attention** when yours doesn't load or the catalog pulled it), its author, when this server received its newest version, its description cut off after four lines, and **Theme**, **Script** or **App**, with the devices it is for where it says it doesn't work on yours. Above the grid: search by name, author and description, the kinds with their counts, the **Works on this browser** switch, a sort by **Recently updated** or **Name**, and how many plugins show; all of it kept while Settings stays open. A card opens a dialog that describes the plugin: **Kind** shows only its badge and **From** only the author's login, each with an info button for the longer text; then what it asks for, the devices it works on, its read me and its versions. **Install…** and **Update…** still open the approval dialog with the full trust text, **Manage** opens an installed plugin under Installed, and an admin's **Remove from this server** and **Change with the assistant** are at its foot. (#797)
- Settings' sidebar has a **Search settings** box (#792). Typing replaces the sections with the settings found, each with its section under it: by name, by explanation ("passphrase" finds Remember unlock and Replace my keys) and by a few other words ("2fa" finds Two-factor sign-in). The sections are found too, the four Plugins entries by words such as "upload" for This server and "safe mode" for Build and test. Only settings this device shows are listed. The arrow keys move through the results and Enter opens one: its section opens with the row in view, marked for a moment, and the box clears. Escape, or the box's Clear button, brings the sections back. On a phone the box is at the top of the list of sections, and a result opens its section alone. (#798)
- Settings → Installed is a section of its own (#793): one row per installed plugin, library and folder installs together, by name, with its kind, where it came from and its on/off switch, and **Filter installed**. Notices above the list name each plugin that needs attention with what fixes it, each update waiting with **Update…**, a library plugin that a folder install replaces here, and which plugin draws a part of the app or a code block language that two plugins claim. A row opens the plugin's pane, at `/settings/installed/<plugin ID>`: **Runs on** (Your account, and This browser or This computer), **Page access**, **Shortcuts**, **Takes over** (in place of the two sections that sat above the old list), **Settings**, **Share to library…** in the desktop app, **Remove**, and **About this plugin**. A plugin asking for its settings opens its pane with them open, and `/settings/plugins` goes on to Installed. (#799)
- Settings → **This server** and **Build and test** have pages of their own (#795), and the Plugins page they stood in for is gone. **This server** lists only what people on the server uploaded, by name: a row has the plugin's name, kind, the same **Installed**, **Update** or **Needs attention** badge as a Catalog card, who uploaded it, when, and what it does, with **Who sees it** (Shared or Only me) for your own and **Install…** for one you haven't installed. A row opens the plugin dialog the Catalog uses, where its owner or an admin removes it, or one version, from the library. **Upload a plugin folder…** is beside the title in a computer's browser, with **Filter this server**; the desktop app says to share an installed plugin from its page instead. Until the server has said which plugins are the catalog's, only your own uploads are listed, with why. **Build and test** has **Build one with the assistant** (left out in safe mode and without AI), **Load a development folder**, in the desktop app **Install a plugin from a folder**, the development folders loaded with **Reload**, each opening as an installed plugin, and **Open without plugins**, with the shortcut and a button that does the same, which turns plugins back on while safe mode is on. `/settings/plugins?tab=library` now opens the Catalog, **Manage plugins** in the safe mode banner opens Installed, and the workshop's link after publishing is **See it under This server**. An installed plugin's **About this plugin** shows the same facts as the plugin dialog, the same way, and the sidebar's dot now also marks a plugin whose version the catalog pulled. (#800)
- A read whose answer sends nothing for 10 seconds after its headers (5 before the vault opens) is given up and its connection closed, as no answer: the app goes offline and reads what it keeps. The wait starts again with each part of the answer that comes. Any answer cut off partway is no answer too, a save's or an attachment's among them, rather than one the app can't read, so `/api/me` cut off no longer says the server isn't WikiStow. The app counts the server as back only once a whole answer came, and going offline gives up a save whose answer is still coming, to send again. The catalog's list of plugins no longer needs a deadline of its own. (#802)
- An invitation's check (`POST /api/invitations/inspect`) and a lookup of a person by email (`POST /api/people/lookup`) now count as reads, so they give up without an answer after 5 and 10 seconds, as other reads do; before, they kept no deadline, and the invite page could sit on its empty card for a minute or more. While offline they still ask the server first, as a write does, since the person just asked for them. (#805)

#### Desktop

- The app gives up its own read from the server a second after the page that asked stopped waiting for its answer, which closes the connection; before, it stayed open until the server answered. (#802)

## 0.35.0-beta.1 - 2026-11-30

### Highlights

#### Features

- Settings now lists its sections on the left and shows one at a time. Security is split into Sign-in, and Vault and keys. Keep for offline and Search by meaning moved from Pages to Offline and search. Plugins are four entries in the same list: Installed, Catalog, This server, and Build and test.
- Settings → Catalog shows the public plugin catalog as a grid of small cards: each plugin’s name, author, when it was last updated and what it does. Search it, narrow it by kind or to what works on your device, and sort it by date or name. A card opens the plugin in a dialog, where you install it.
- Settings has a search box above its sections. Type a few letters, such as "pass", to list the settings that match, each with its section, then choose one to go to it.
- Installed plugins are now one plain list, with updates and anything that needs you above it. Click a plugin for a page of its own: where it runs, its pages, shortcuts and settings, and what it takes over.
- Settings → This server lists only the plugins people on your server uploaded, and is where you upload one and choose who sees yours. Settings → Build and test has the plugin workshop, loading a plugin from a folder, and a button that restarts without plugins. They replace the Plugins page, whose links lead to the new places.

#### Fixes

- When the server sends the start of an answer and then nothing more, the app now gives up after 10 seconds and goes offline, as it does for a server that doesn't answer at all, instead of waiting until you reload. A large answer on a slow connection still takes as long as it needs.

### Changes

#### App

- Settings is two panes (#791): a sidebar of sections under You, This app and Plugins, and the one section shown, each at an address of its own (`/settings/vault`). On a phone the list is the first screen, and a section shows alone with a link back. Security became **Sign-in** (Password, Two-factor sign-in, Passkeys, Desktop apps) and **Vault and keys** (Lock when idle, Remember unlock, Replace my keys, People who replaced their keys, now behind **Review**); **Offline and search** took Keep for offline and Search by meaning from Pages. A row is its name, one line of state and its control: the fuller explanation is in its form or dialog, or behind an info button beside the name where the control acts at once. A heading, "On this browser" or "On this computer", over a card replaces the pill on each row. The sidebar's Installed, Catalog and This server count their plugins once the vault is open, with a dot on Installed when a plugin needs attention. Old links (`/settings#appearance`, `/settings#password`, `/settings/plugins`) still land. (#796)
- Settings → **Catalog** has a page of its own (#794): only the public plugin catalog's plugins, as a grid of small cards, each one button with the plugin's name, a badge when you installed it (**Installed**, **Update** when a newer version waits, **Needs attention** when yours doesn't load or the catalog pulled it), its author, when this server received its newest version, its description cut off after four lines, and **Theme**, **Script** or **App**, with the devices it is for where it says it doesn't work on yours. Above the grid: search by name, author and description, the kinds with their counts, the **Works on this browser** switch, a sort by **Recently updated** or **Name**, and how many plugins show; all of it kept while Settings stays open. A card opens a dialog that describes the plugin: **Kind** shows only its badge and **From** only the author's login, each with an info button for the longer text; then what it asks for, the devices it works on, its read me and its versions. **Install…** and **Update…** still open the approval dialog with the full trust text, **Manage** opens an installed plugin under Installed, and an admin's **Remove from this server** and **Change with the assistant** are at its foot. (#797)
- Settings' sidebar has a **Search settings** box (#792). Typing replaces the sections with the settings found, each with its section under it: by name, by explanation ("passphrase" finds Remember unlock and Replace my keys) and by a few other words ("2fa" finds Two-factor sign-in). The sections are found too, the four Plugins entries by words such as "upload" for This server and "safe mode" for Build and test. Only settings this device shows are listed. The arrow keys move through the results and Enter opens one: its section opens with the row in view, marked for a moment, and the box clears. Escape, or the box's Clear button, brings the sections back. On a phone the box is at the top of the list of sections, and a result opens its section alone. (#798)
- Settings → Installed is a section of its own (#793): one row per installed plugin, library and folder installs together, by name, with its kind, where it came from and its on/off switch, and **Filter installed**. Notices above the list name each plugin that needs attention with what fixes it, each update waiting with **Update…**, a library plugin that a folder install replaces here, and which plugin draws a part of the app or a code block language that two plugins claim. A row opens the plugin's pane, at `/settings/installed/<plugin ID>`: **Runs on** (Your account, and This browser or This computer), **Page access**, **Shortcuts**, **Takes over** (in place of the two sections that sat above the old list), **Settings**, **Share to library…** in the desktop app, **Remove**, and **About this plugin**. A plugin asking for its settings opens its pane with them open, and `/settings/plugins` goes on to Installed. (#799)
- Settings → **This server** and **Build and test** have pages of their own (#795), and the Plugins page they stood in for is gone. **This server** lists only what people on the server uploaded, by name: a row has the plugin's name, kind, the same **Installed**, **Update** or **Needs attention** badge as a Catalog card, who uploaded it, when, and what it does, with **Who sees it** (Shared or Only me) for your own and **Install…** for one you haven't installed. A row opens the plugin dialog the Catalog uses, where its owner or an admin removes it, or one version, from the library. **Upload a plugin folder…** is beside the title in a computer's browser, with **Filter this server**; the desktop app says to share an installed plugin from its page instead. Until the server has said which plugins are the catalog's, only your own uploads are listed, with why. **Build and test** has **Build one with the assistant** (left out in safe mode and without AI), **Load a development folder**, in the desktop app **Install a plugin from a folder**, the development folders loaded with **Reload**, each opening as an installed plugin, and **Open without plugins**, with the shortcut and a button that does the same, which turns plugins back on while safe mode is on. `/settings/plugins?tab=library` now opens the Catalog, **Manage plugins** in the safe mode banner opens Installed, and the workshop's link after publishing is **See it under This server**. An installed plugin's **About this plugin** shows the same facts as the plugin dialog, the same way, and the sidebar's dot now also marks a plugin whose version the catalog pulled. (#800)
- A read whose answer sends nothing for 10 seconds after its headers (5 before the vault opens) is given up and its connection closed, as no answer: the app goes offline and reads what it keeps. The wait starts again with each part of the answer that comes. Any answer cut off partway is no answer too, a save's or an attachment's among them, rather than one the app can't read, so `/api/me` cut off no longer says the server isn't WikiStow. The app counts the server as back only once a whole answer came, and going offline gives up a save whose answer is still coming, to send again. The catalog's list of plugins no longer needs a deadline of its own. (#802)

#### Desktop

- The app gives up its own read from the server a second after the page that asked stopped waiting for its answer, which closes the connection; before, it stayed open until the server answered. (#802)

## 0.34.0 - 2026-11-29

### Highlights

#### Upgrade notes

- Servers now follow the public plugin catalog every hour, adding its plugins to the plugin library, where nothing runs until someone installs it. To turn that off, set `PLUGIN_CATALOG=off` in the server’s environment. Plugin IDs the catalog lists can no longer be uploaded as your server’s own.

#### Features

- Settings → Plugins lists plugins from the public plugin catalog beside your server’s own, marked Catalog, with their author and a link to their source where the server knows them, and Read me shows a plugin’s README. Installing one says it comes from the catalog and that its author signed it. The library’s search finds plugins by author too.
- Plugin authors can publish to the public plugin catalog: `wikistow plugin key` makes your signing key, and `wikistow plugin pack` turns a plugin exported from the desktop app’s workshop into a signed version to release and list.

### Changes

#### App

- Settings → Plugins marks the public plugin catalog's plugins (#780) **Catalog**, names their author and links their source, where the server knows them, in place of who uploaded them, and offers admins **Remove from this server**, which keeps the server from taking it again. **Read me** shows a version's README (its `README.md` or its source's), read as a comment is. The approval dialog says a catalog plugin's author signed the version, a pulled version gives the catalog's reason, admins see catalog IDs the server's own plugins keep, and the library's search matches the author's name. New routes `GET /api/plugins/catalog` and `GET /api/plugins/:pluginId/versions/:hash/readme`. (#785)

#### Server

- The server follows the public plugin catalog (#780) every hour: it checks every version's signature, downloads each new version from its author's release and checks its files, and adds it to the plugin library, listed under its author's name. Catalog plugin IDs are reserved, versions go only when the catalog pulls them, and one an administrator removes stays removed. `PLUGIN_CATALOG` names another catalog, or `off` (docs/operations.md, The plugin catalog). (#784)

#### CLI

- Commands for a plugin's author and the public plugin catalog (#780), which need no enrolling: `plugin key` makes your plugin signing key, kept in the CLI's directory, and shows its public key; `plugin pack FOLDER` turns a built plugin's folder, such as the workshop's Export…, into the bundle a release attaches, with its signed entry for the catalog; `plugin sign ID HASH` signs a version again after a new key; and `plugin catalog DIR` checks the catalog as its CI will, with `--base` to say what needs a maintainer and `--download` to check each new version's files. (#783)

#### Development

- The plugin catalog's format (#780, `wikistow/protocol.md` section 19): `authors/<login>.json`, `plugins/<id>.json` and `removed.json` in a Git repository, built into one `catalog.json`; authors sign each version's hash (`plugin-catalog-version/v1`); a change that only adds versions needs no person; and a version's files come as a JSON bundle on its release, read within the library's limits and checked against its entry (`@wikistow/client/plugin-catalog`). (#782)

## 0.34.0-beta.1 - 2026-11-29

### Highlights

#### Upgrade notes

- Servers now follow the public plugin catalog every hour, adding its plugins to the plugin library, where nothing runs until someone installs it. To turn that off, set `PLUGIN_CATALOG=off` in the server’s environment. Plugin IDs the catalog lists can no longer be uploaded as your server’s own.

#### Features

- Settings → Plugins lists plugins from the public plugin catalog beside your server’s own, marked Catalog, with their author and a link to their source where the server knows them, and Read me shows a plugin’s README. Installing one says it comes from the catalog and that its author signed it. The library’s search finds plugins by author too.
- Plugin authors can publish to the public plugin catalog: `wikistow plugin key` makes your signing key, and `wikistow plugin pack` turns a plugin exported from the desktop app’s workshop into a signed version to release and list.

### Changes

#### App

- Settings → Plugins marks the public plugin catalog's plugins (#780) **Catalog**, names their author and links their source, where the server knows them, in place of who uploaded them, and offers admins **Remove from this server**, which keeps the server from taking it again. **Read me** shows a version's README (its `README.md` or its source's), read as a comment is. The approval dialog says a catalog plugin's author signed the version, a pulled version gives the catalog's reason, admins see catalog IDs the server's own plugins keep, and the library's search matches the author's name. New routes `GET /api/plugins/catalog` and `GET /api/plugins/:pluginId/versions/:hash/readme`. (#785)

#### Server

- The server follows the public plugin catalog (#780) every hour: it checks every version's signature, downloads each new version from its author's release and checks its files, and adds it to the plugin library, listed under its author's name. Catalog plugin IDs are reserved, versions go only when the catalog pulls them, and one an administrator removes stays removed. `PLUGIN_CATALOG` names another catalog, or `off` (docs/operations.md, The plugin catalog). (#784)

#### CLI

- Commands for a plugin's author and the public plugin catalog (#780), which need no enrolling: `plugin key` makes your plugin signing key, kept in the CLI's directory, and shows its public key; `plugin pack FOLDER` turns a built plugin's folder, such as the workshop's Export…, into the bundle a release attaches, with its signed entry for the catalog; `plugin sign ID HASH` signs a version again after a new key; and `plugin catalog DIR` checks the catalog as its CI will, with `--base` to say what needs a maintainer and `--download` to check each new version's files. (#783)

#### Development

- The plugin catalog's format (#780, `wikistow/protocol.md` section 19): `authors/<login>.json`, `plugins/<id>.json` and `removed.json` in a Git repository, built into one `catalog.json`; authors sign each version's hash (`plugin-catalog-version/v1`); a change that only adds versions needs no person; and a version's files come as a JSON bundle on its release, read within the library's limits and checked against its entry (`@wikistow/client/plugin-catalog`). (#782)

## 0.33.0 - 2026-11-29

### Highlights

#### Fixes

- On a short window, such as a phone held sideways, a list that opens from a field (What’s new’s release finder, Add property, the AI model field) fits in the window, so the option the arrow keys reach always shows.
- A plugin’s text and number settings keep what you last typed: typing the saved value back while another save is on its way saves it, and a number typed as `05` shows as `5` once saved.

### Changes

#### App

- A plugin's text and number settings compare what is typed by value, and with the value on its way while a save is: the value stored, typed back while another save is on its way, is saved, so it is the last value, and a number typed in another form, such as `05` for 5, shows as stored once committed and follows the plugin's later changes. (#776)
- The app's comboboxes (What's new's release finder, Add property, and the AI model field) fit their list to the room the window has: no taller than the space under the field, or over it when there is more room there, inside the page and clear of its bars, and fitted again as the window or the keyboard changes it. The option the arrows reach always shows, and still only the list scrolls. (#777)

#### Development

- A browser test can import the app's stylesheet (`src/styles/app.css`) to lay out as the app does: the `ui-browser` project runs the web app's Tailwind. (#777)

## 0.33.0-beta.1 - 2026-11-29

### Highlights

#### Fixes

- On a short window, such as a phone held sideways, a list that opens from a field (What’s new’s release finder, Add property, the AI model field) fits in the window, so the option the arrow keys reach always shows.
- A plugin’s text and number settings keep what you last typed: typing the saved value back while another save is on its way saves it, and a number typed as `05` shows as `5` once saved.

### Changes

#### App

- A plugin's text and number settings compare what is typed by value, and with the value on its way while a save is: the value stored, typed back while another save is on its way, is saved, so it is the last value, and a number typed in another form, such as `05` for 5, shows as stored once committed and follows the plugin's later changes. (#776)
- The app's comboboxes (What's new's release finder, Add property, and the AI model field) fit their list to the room the window has: no taller than the space under the field, or over it when there is more room there, inside the page and clear of its bars, and fitted again as the window or the keyboard changes it. The option the arrows reach always shows, and still only the list scrolls. (#777)

#### Development

- A browser test can import the app's stylesheet (`src/styles/app.css`) to lay out as the app does: the `ui-browser` project runs the web app's Tailwind. (#777)

## 0.32.0 - 2026-11-28

### Highlights

#### Upgrade notes

- Replacing keys is on by default. A server administrator can turn it off with `IDENTITY_ROTATION=off`. Before you replace your keys, update WikiStow on your other devices and the `wikistow` CLI your agents use: older versions can’t open your new vault. Owners using the desktop app or the CLI should update too: an older one can’t change keys in a shared folder whose member replaced theirs, and shows a key-change warning where an updated one says that someone replaced their keys.

#### Features

- Replace my keys, in Settings → Security, is for when someone else may have your keys, such as when someone used a device of yours while it was unlocked, or saw your recovery key. It makes you new keys, a new passphrase and a new recovery key, and signs out your other devices. People you share with move to your new keys, with a notice. Then your app gives your shared folders new keys, and asks who keeps access. In a space you own with others, another owner adds you again; a space you own alone can be copied into a new one to share again.

#### UI polish

- What’s new finds a release from one field, by its version or date, or a change by the words in its highlights.
- Giving access to someone who replaced their keys asks in plain words: who replaced their keys, who keeps access, and Give access.
- A plugin’s Settings, on the Plugins page, opens in a dialog.
- A beta server’s browser tab shows WikiStow’s mark in violet, as the beta desktop app does.

### Changes

#### App

- Replace my keys, in Settings → Security, now that the server lets people use it by default (#327). Before you confirm, it names the spaces you own alone, where nobody can add you again, and those you own with others. Once your keys are replaced, **Finish replacing your keys** gives each of your shared folders new keys, with the people your old key gave access to listed unticked, and is offered again at each unlock until it is done. An owner sees someone who replaced their keys under **Give access** with **Rotate keys and give access**; a co-owner is offered to add again an owner who replaced theirs, or to remove them instead; and a space you own alone can be copied into a new one, shared with nobody. (#767)
- **Replace my keys** in Settings → Security opens a dialog in place of a form under its row; Escape and a click outside don't close it (`closesOnEscape` on `DialogContent`). The notice that a contact replaced their keys isn't closed by a click outside it, starts with the focus on its title, takes a press on its buttons only once it has been on screen 600 ms, and counts as seen only on **OK** or a decline. **Rotate keys and give access** asks "Rotate keys and give *Name* access?", says they replaced their keys and need access again, lists who keeps access, and confirms with **Give access**, leaving out what new keys do (`plain` on `RotationConfirm`). What's new's field, now **Find a release or a change**, lists releases whose highlights hold every word typed, with the first such highlight, and marks the words in the release it opens (`match` on `Combobox`). A web build of a prerelease shows `favicon-beta.svg` (#771). (#773)
- What's new goes to a release from one field, in place of a pill for each: it lists every release with its date and Prerelease and This version marks, narrows as a version or a date is typed, and opens the one chosen by mouse, by the arrows or by Enter. The app's comboboxes, Add property among them, keep the list open for a press on its scrollbar, leave keys an input method composes alone, stay under the sticky bars and scroll only their list. (#760)
- A plugin's **Settings** on the Plugins page opens a dialog, titled with its name, in place of opening its settings under its row: the fields its manifest declares, then its own sections, scrolling on their own. A field still being typed in when the dialog closes is saved, and a save that fails after it closed is said in the row. `?plugin=` opens the dialog. Dialogs now show themselves before what they hold is drawn, so a plugin's section measures the dialog it is in. (#762)

#### Server

- A setting, `IDENTITY_ROTATION`, for the route that replaces a person's identity keys: on unless set to `off` (docs/operations.md, Replacing keys). (#755, #767)

#### Development

- Board work is planned by release: each issue's milestone is the version it ships in, or Later. `board add` files into the next minor version by default, `board plan` moves an issue, `board ship` closes a released version, and `board check` finds issues with no release. (#772)
- The docs mark replacing identity keys built (#327): `wikistow/protocol.md` section 4.6 and Q4 describe what is built, with the parts the issue left out marked *Not built* as known limits, and `wikistow.md`, `wikistow/CONTEXT.md` and `wikistow/ui-design.md` follow. (#768)
- The app's screens for shares after someone replaced their keys (#327), on `planFinishing`, `planRekey`, `ownersToAddAgain` and `ownedSpaces`, and e2e tests with `IDENTITY_ROTATION` at its new default. `planOwnerRemoval` and `planRekey` take the offers an owner ticked, checked with `changedBeyondTicks`, and `ownedSpaces` says which spaces the rotation changed (`earlierKey`). (#767)
- Shares after someone replaced their keys (#327), where the server's `IDENTITY_ROTATION` is on: the server refuses a share rotation sealed to a key a member replaced, and takes `rekeyed` and `waiting` in rotations, so an owner gives them the share again at their new key, and only by a rotation. In the client library, a person's own shares rotate from versions their earlier key sealed (`planFinishing`), the members only that key gave access are offered unticked and otherwise wait, and a co-owner adds a rotated owner again (`ownersToAddAgain`). A member with no envelope an owner sealed now waits through a rotation, where they were removed. A tab that reloads in the middle of **Replace my keys** knows the rotation as its own, and no longer asks **Did you replace your keys?** (#764). (#766)
- The app says when a contact replaced their keys (#327), where the server's `IDENTITY_ROTATION` is on: a notice with the key you had and the new one, **Not them?** to decline it, and, where an owner accepted the key you declined, which spaces and who added it. Settings → Security lists the people followed, to see both keys again. (#765)
- Following a rotation (#327), for where the server's `IDENTITY_ROTATION` is on: apps and the CLI move a contact's pin along a checked chain of statements to their new key, a decline puts it back and stops following them on every device, and a chain that doesn't check out stays a key change. Someone who replaced their keys opens what was sealed to their earlier ones, the server serves envelopes at every key version, and devices seal what they kept again under the new key. (#763)
- **Replace my keys** in Settings → Security (#327), shown only where the server's `IDENTITY_ROTATION` is on: new keys, a new passphrase and recovery key, and the agents you tick kept. The app now unlocks a format 2 vault, and a device whose keys were replaced elsewhere asks **Did you replace your keys?** before it asks for a passphrase. (#756)
- The server's route for replacing a person's identity keys (#327), behind `IDENTITY_ROTATION`: it takes the statement both keys sign, the new vault, the first contacts version at the new key and the agents kept or revoked in one transaction, signs out the person's other devices and ends live sessions in their spaces, and from then on refuses anything signed with the old key. Two routes serve a person's statements and earlier keys, and the client builds the request (`prepareRotation`). (#755)

## 0.32.0-beta.2 - 2026-11-28

### Highlights

#### Fixes

- The notice that a contact replaced their keys no longer closes, as if seen, when a click lands on it just as it opens. Closed without OK, it shows again the next time you open WikiStow.

#### UI polish

- Replace my keys opens in a dialog of its own, which only its close button closes.
- Giving access to someone who replaced their keys asks in plain words: who replaced their keys, who keeps access, and Give access.
- What’s new finds a change by the words in its highlights, as well as a release by its version or date.
- A beta server’s browser tab shows WikiStow’s mark in violet, as the beta desktop app does.

### Changes

#### App

- **Replace my keys** in Settings → Security opens a dialog in place of a form under its row; Escape and a click outside don't close it (`closesOnEscape` on `DialogContent`). The notice that a contact replaced their keys isn't closed by a click outside it, starts with the focus on its title, takes a press on its buttons only once it has been on screen 600 ms, and counts as seen only on **OK** or a decline. **Rotate keys and give access** asks "Rotate keys and give *Name* access?", says they replaced their keys and need access again, lists who keeps access, and confirms with **Give access**, leaving out what new keys do (`plain` on `RotationConfirm`). What's new's field, now **Find a release or a change**, lists releases whose highlights hold every word typed, with the first such highlight, and marks the words in the release it opens (`match` on `Combobox`). A web build of a prerelease shows `favicon-beta.svg` (#771). (#773)

#### Development

- Board work is planned by release: each issue's milestone is the version it ships in, or Later. `board add` files into the next minor version by default, `board plan` moves an issue, `board ship` closes a released version, and `board check` finds issues with no release. (#772)

## 0.32.0-beta.1 - 2026-11-28

### Highlights

#### Upgrade notes

- Replacing keys is on by default. A server administrator can turn it off with `IDENTITY_ROTATION=off`. Before you replace your keys, update WikiStow on your other devices and the `wikistow` CLI your agents use: older versions can’t open your new vault. Owners using the desktop app or the CLI should update too: an older one can’t change keys in a shared folder whose member replaced theirs, and shows a key-change warning where an updated one says that someone replaced their keys.

#### Features

- Replace my keys, in Settings → Security, is for when someone else may have your keys, such as when someone used a device of yours while it was unlocked, or saw your recovery key. It makes you new keys, a new passphrase and a new recovery key, and signs out your other devices. People you share with move to your new keys, with a notice. Then your app gives your shared folders new keys, and asks who keeps access. In a space you own with others, another owner adds you again; a space you own alone can be copied into a new one to share again.

#### UI polish

- What’s new opens a release from one field, which narrows as you type a version or a date.
- A plugin’s Settings, on the Plugins page, opens in a dialog.

### Changes

#### App

- Replace my keys, in Settings → Security, now that the server lets people use it by default (#327). Before you confirm, it names the spaces you own alone, where nobody can add you again, and those you own with others. Once your keys are replaced, **Finish replacing your keys** gives each of your shared folders new keys, with the people your old key gave access to listed unticked, and is offered again at each unlock until it is done. An owner sees someone who replaced their keys under **Give access** with **Rotate keys and give access**; a co-owner is offered to add again an owner who replaced theirs, or to remove them instead; and a space you own alone can be copied into a new one, shared with nobody. (#767)
- What's new goes to a release from one field, in place of a pill for each: it lists every release with its date and Prerelease and This version marks, narrows as a version or a date is typed, and opens the one chosen by mouse, by the arrows or by Enter. The app's comboboxes, Add property among them, keep the list open for a press on its scrollbar, leave keys an input method composes alone, stay under the sticky bars and scroll only their list. (#760)
- A plugin's **Settings** on the Plugins page opens a dialog, titled with its name, in place of opening its settings under its row: the fields its manifest declares, then its own sections, scrolling on their own. A field still being typed in when the dialog closes is saved, and a save that fails after it closed is said in the row. `?plugin=` opens the dialog. Dialogs now show themselves before what they hold is drawn, so a plugin's section measures the dialog it is in. (#762)

#### Server

- A setting, `IDENTITY_ROTATION`, for the route that replaces a person's identity keys: on unless set to `off` (docs/operations.md, Replacing keys). (#755, #767)

#### Development

- The docs mark replacing identity keys built (#327): `wikistow/protocol.md` section 4.6 and Q4 describe what is built, with the parts the issue left out marked *Not built* as known limits, and `wikistow.md`, `wikistow/CONTEXT.md` and `wikistow/ui-design.md` follow. (#768)
- The app's screens for shares after someone replaced their keys (#327), on `planFinishing`, `planRekey`, `ownersToAddAgain` and `ownedSpaces`, and e2e tests with `IDENTITY_ROTATION` at its new default. `planOwnerRemoval` and `planRekey` take the offers an owner ticked, checked with `changedBeyondTicks`, and `ownedSpaces` says which spaces the rotation changed (`earlierKey`). (#767)
- Shares after someone replaced their keys (#327), where the server's `IDENTITY_ROTATION` is on: the server refuses a share rotation sealed to a key a member replaced, and takes `rekeyed` and `waiting` in rotations, so an owner gives them the share again at their new key, and only by a rotation. In the client library, a person's own shares rotate from versions their earlier key sealed (`planFinishing`), the members only that key gave access are offered unticked and otherwise wait, and a co-owner adds a rotated owner again (`ownersToAddAgain`). A member with no envelope an owner sealed now waits through a rotation, where they were removed. A tab that reloads in the middle of **Replace my keys** knows the rotation as its own, and no longer asks **Did you replace your keys?** (#764). (#766)
- The app says when a contact replaced their keys (#327), where the server's `IDENTITY_ROTATION` is on: a notice with the key you had and the new one, **Not them?** to decline it, and, where an owner accepted the key you declined, which spaces and who added it. Settings → Security lists the people followed, to see both keys again. (#765)
- Following a rotation (#327), for where the server's `IDENTITY_ROTATION` is on: apps and the CLI move a contact's pin along a checked chain of statements to their new key, a decline puts it back and stops following them on every device, and a chain that doesn't check out stays a key change. Someone who replaced their keys opens what was sealed to their earlier ones, the server serves envelopes at every key version, and devices seal what they kept again under the new key. (#763)
- **Replace my keys** in Settings → Security (#327), shown only where the server's `IDENTITY_ROTATION` is on: new keys, a new passphrase and recovery key, and the agents you tick kept. The app now unlocks a format 2 vault, and a device whose keys were replaced elsewhere asks **Did you replace your keys?** before it asks for a passphrase. (#756)
- The server's route for replacing a person's identity keys (#327), behind `IDENTITY_ROTATION`: it takes the statement both keys sign, the new vault, the first contacts version at the new key and the agents kept or revoked in one transaction, signs out the person's other devices and ends live sessions in their spaces, and from then on refuses anything signed with the old key. Two routes serve a person's statements and earlier keys, and the client builds the request (`prepareRotation`). (#755)

## 0.31.0 - 2026-11-27

### Highlights

#### Maintenance

- A vault saved by a newer version of WikiStow now asks you to update the app to unlock it, where it said “Try again in a moment”. This prepares for replacing your keys, which comes in a later release.

### Changes

#### App

- A vault saved by a newer version of WikiStow, as one will be once someone replaces their keys, now asks you to update the app to unlock it, where it said "Try again in a moment". A device keeps the vault it unlocks offline with, and the desktop app keeps a remembered unlock, until you update. (#751)

#### Development

- The formats and checks for replacing a person's identity keys (ADR 0018, #327): the rotation statement and chains of them, the format 2 vault and its keyring, earlier keys in `TrustStore`, and their test vectors. Nothing uses them yet, and the server still registers people at key version 1 only. (#751)
- Work is now built from its issue, with no new ADRs or protocol review rounds; a pull request's code review is the design review, and `board check` no longer reads ADR steps. (#750)
- The web clipper is marked built, now that both store listings are public, and the docs link to the Chrome Web Store and Mozilla Add-ons. (#749)

## 0.31.0-beta.1 - 2026-11-26

### Highlights

#### Maintenance

- A vault saved by a newer version of WikiStow now asks you to update the app to unlock it, where it said “Try again in a moment”. This prepares for replacing your keys, which comes in a later release.

### Changes

#### App

- A vault saved by a newer version of WikiStow, as one will be once someone replaces their keys, now asks you to update the app to unlock it, where it said "Try again in a moment". A device keeps the vault it unlocks offline with, and the desktop app keeps a remembered unlock, until you update. (#751)

#### Development

- The formats and checks for replacing a person's identity keys (ADR 0018, #327): the rotation statement and chains of them, the format 2 vault and its keyring, earlier keys in `TrustStore`, and their test vectors. Nothing uses them yet, and the server still registers people at key version 1 only. (#751)
- Work is now built from its issue, with no new ADRs or protocol review rounds; a pull request's code review is the design review, and `board check` no longer reads ADR steps. (#750)
- The web clipper is marked built, now that both store listings are public, and the docs link to the Chrome Web Store and Mozilla Add-ons. (#749)

## 0.30.4 - 2026-11-25

### Highlights

#### Fixes

- Ticking a task while reading no longer ticks another task when the page changed just before the newer text showed.
- In the visual editor, bold, italic or strikethrough beside a no-break space (Option+Space on a Mac) no longer sends the page to source mode.

#### Maintenance

- The server warns in its log when a share, a move, ending a share or adding an owner nears the size or time one request allows.
- The desktop app runs on Electron 44.11.6.

### Changes

#### App

- Ticking a task while reading: a box ticked just before a newer text of the page shows, such as one another tab published, no longer ticks whichever task the newer text has in its place. Where two tasks share a line, such as two sections each with a `Call` task, the tick is left out and the page says why, as it does for a tick made just before the page changed. (#742)
- In the visual editor, bold, italic or strikethrough that starts or ends beside a no-break space (Option+Space on a Mac) no longer sends the page to source mode. The space is saved as typed, outside the mark, as an ordinary space is. (#744)

#### Server

- The server logs a `bulk-request-large` warning when making a share, a move, ending a share or adding an owner sends more than 32 MiB, half the 64 MiB a request may carry, or takes more than 30 seconds. The line names the route, the body's size, the time taken and the space, so you see a library outgrowing one request before sharing it fails. (#735)

#### Releases and packaging

- Electron 44.11.6, from 44.11.5.

#### Development

- ADR 0018 accepts a design for replacing a person's identity keys when they may have leaked, with the protocol change and its review rounds. It isn't built yet. (#733)

## 0.30.4-beta.1 - 2026-11-25

### Highlights

#### Fixes

- Ticking a task while reading no longer ticks another task when the page changed just before the newer text showed.
- In the visual editor, bold, italic or strikethrough beside a no-break space (Option+Space on a Mac) no longer sends the page to source mode.

#### Maintenance

- The server warns in its log when a share, a move, ending a share or adding an owner nears the size or time one request allows.
- The desktop app runs on Electron 44.11.6.

### Changes

#### App

- Ticking a task while reading: a box ticked just before a newer text of the page shows, such as one another tab published, no longer ticks whichever task the newer text has in its place. Where two tasks share a line, such as two sections each with a `Call` task, the tick is left out and the page says why, as it does for a tick made just before the page changed. (#742)
- In the visual editor, bold, italic or strikethrough that starts or ends beside a no-break space (Option+Space on a Mac) no longer sends the page to source mode. The space is saved as typed, outside the mark, as an ordinary space is. (#744)

#### Server

- The server logs a `bulk-request-large` warning when making a share, a move, ending a share or adding an owner sends more than 32 MiB, half the 64 MiB a request may carry, or takes more than 30 seconds. The line names the route, the body's size, the time taken and the space, so you see a library outgrowing one request before sharing it fails. (#735)

#### Releases and packaging

- Electron 44.11.6, from 44.11.5.

#### Development

- ADR 0018 accepts a design for replacing a person's identity keys when they may have leaked, with the protocol change and its review rounds. It isn't built yet. (#733)

## 0.30.3 - 2026-11-24

### Highlights

#### Fixes

- In a live session, a space typed at the end of a line in the visual editor is no longer lost when someone else changes it at the same moment.
- Ticking a task while reading no longer lands on another task with the same line when the page changed just before the tick was saved.
- On Linux, logging out with the desktop app open no longer makes it crash.
- A screenshot clip cut short by a reload or a lock adds its screenshot to the page it made, rather than making a second page.
- In the visual editor, Comment over selected table cells quotes all of them, and bold ending at a line break before a link no longer sends the page to source mode.
- Suspending someone no longer fails while they unpublish a page or end its public link.

### Changes

#### App

- Live editing: a draft someone saved elsewhere while the app was getting back into a lost session is no longer missed when the app goes on without joining again, as when it had nothing of the person's to keep. The editor showed the old draft, and **Publish** published one the person never saw. (#722)
- In the visual editor, Comment over cells selected in a table quotes them from the first to the last, as the page reads, rather than only the last cell. (#721)
- Live editing: a space typed at the end of a paragraph or heading in the visual editor is no longer lost when someone else changes that block or the one beside it at the same moment, which ran the next word typed into the one before. The visual editor now keeps the spaces a paragraph or heading ends with in the page, as it writes them. (#723)
- A public link's copy lists the other pages in its query tables by when the server saved them, not by this device's clock, for pages published from this device too. A device whose clock ran fast or slow could list them out of order. (#725)
- In the visual editor, bold or another mark that ends at a line break, where a link starts inside it and goes on past the break, no longer sends the page to source mode. (#731)
- Ticking a task while reading: where two tasks share a line, such as two sections each with a `Call` task, and anyone changed the page in the seconds before the tick was saved, the tick is left out and the page says why, rather than maybe landing on the other task. A tick on a line no other task has is saved as before. (#729)

#### Desktop

- On Linux, logging out with the app open, or stopping it with `systemctl`, no longer crashes it with a core dump, after which Ubuntu offered to report a problem. The launcher starts it with `--no-unsandboxed-zygote`, so the app can start its GPU process again when the session ends that process and the zygote first. (#727)
- Web clipper: a screenshot clip that a reload or a lock cut short adds its screenshot to the page it made, rather than putting that page in the trash and making another. Where you can add pages to a shared folder but not trash them, it no longer leaves two pages, and if adding it fails, the page with your note and link stays. (#734)

#### Server

- Suspending someone no longer fails while that person unpublishes a page, turns its public link off, changes who can publish, deletes a space or moves a page to another space, where it ended a public link they shared or a copy they uploaded. (#724)

#### Development

- Four CI checks that failed at random now wait for what they check: the live restore test for the other app to hear the saved head, the live-fold limit allows 15 seconds, the clipper's area screenshot test for the overlay and the clip, and the Windows Arm uninstall check for its shortcut and manifests, saying what still runs when it times out. (#726)
- ADR 0019 accepts a design for sending very large shares and moves in parts, with the protocol change and its review rounds. It isn't built yet. (#732)

## 0.30.3-beta.1 - 2026-11-24

### Highlights

#### Fixes

- In a live session, a space typed at the end of a line in the visual editor is no longer lost when someone else changes it at the same moment.
- Ticking a task while reading no longer lands on another task with the same line when the page changed just before the tick was saved.
- On Linux, logging out with the desktop app open no longer makes it crash.
- A screenshot clip cut short by a reload or a lock adds its screenshot to the page it made, rather than making a second page.
- In the visual editor, Comment over selected table cells quotes all of them, and bold ending at a line break before a link no longer sends the page to source mode.
- Suspending someone no longer fails while they unpublish a page or end its public link.

### Changes

#### App

- Live editing: a draft someone saved elsewhere while the app was getting back into a lost session is no longer missed when the app goes on without joining again, as when it had nothing of the person's to keep. The editor showed the old draft, and **Publish** published one the person never saw. (#722)
- In the visual editor, Comment over cells selected in a table quotes them from the first to the last, as the page reads, rather than only the last cell. (#721)
- Live editing: a space typed at the end of a paragraph or heading in the visual editor is no longer lost when someone else changes that block or the one beside it at the same moment, which ran the next word typed into the one before. The visual editor now keeps the spaces a paragraph or heading ends with in the page, as it writes them. (#723)
- A public link's copy lists the other pages in its query tables by when the server saved them, not by this device's clock, for pages published from this device too. A device whose clock ran fast or slow could list them out of order. (#725)
- In the visual editor, bold or another mark that ends at a line break, where a link starts inside it and goes on past the break, no longer sends the page to source mode. (#731)
- Ticking a task while reading: where two tasks share a line, such as two sections each with a `Call` task, and anyone changed the page in the seconds before the tick was saved, the tick is left out and the page says why, rather than maybe landing on the other task. A tick on a line no other task has is saved as before. (#729)

#### Desktop

- On Linux, logging out with the app open, or stopping it with `systemctl`, no longer crashes it with a core dump, after which Ubuntu offered to report a problem. The launcher starts it with `--no-unsandboxed-zygote`, so the app can start its GPU process again when the session ends that process and the zygote first. (#727)
- Web clipper: a screenshot clip that a reload or a lock cut short adds its screenshot to the page it made, rather than putting that page in the trash and making another. Where you can add pages to a shared folder but not trash them, it no longer leaves two pages, and if adding it fails, the page with your note and link stays. (#734)

#### Server

- Suspending someone no longer fails while that person unpublishes a page, turns its public link off, changes who can publish, deletes a space or moves a page to another space, where it ended a public link they shared or a copy they uploaded. (#724)

#### Development

- Four CI checks that failed at random now wait for what they check: the live restore test for the other app to hear the saved head, the live-fold limit allows 15 seconds, the clipper's area screenshot test for the overlay and the clip, and the Windows Arm uninstall check for its shortcut and manifests, saying what still runs when it times out. (#726)
- ADR 0019 accepts a design for sending very large shares and moves in parts, with the protocol change and its review rounds. It isn't built yet. (#732)

## 0.30.2 - 2026-11-23

### Highlights

#### Fixes

- In live editing, many deletions scattered across a long page no longer slow typing for everyone in the session.
- A file added just as live editing stops is no longer said not to have been added, so trying again no longer adds it twice.

### Changes

#### App

- Live editing: a session with many deletions scattered across a long page no longer makes typing slower for everyone in it, as comparing what each app holds now takes time in step with the deletions rather than with their square. A file added just as live editing stops is no longer said not to have been added, when trying again added it twice. (#715)

#### Releases and packaging

- The release gives Mozilla Add-ons the web clipper's category as Bookmarks alone, as Mozilla refuses Other beside another category. 0.30.1's submission was refused for it. (#713)

#### Development

- A version pull request that changes only the version and the changelog can merge without waiting for CI, once `.claude/version-check.sh` passes on a `main` whose CI passed. (#714)

## 0.30.2-beta.1 - 2026-11-23

### Highlights

#### Fixes

- In live editing, many deletions scattered across a long page no longer slow typing for everyone in the session.
- A file added just as live editing stops is no longer said not to have been added, so trying again no longer adds it twice.

### Changes

#### App

- Live editing: a session with many deletions scattered across a long page no longer makes typing slower for everyone in it, as comparing what each app holds now takes time in step with the deletions rather than with their square. A file added just as live editing stops is no longer said not to have been added, when trying again added it twice. (#715)

#### Releases and packaging

- The release gives Mozilla Add-ons the web clipper's category as Bookmarks alone, as Mozilla refuses Other beside another category. 0.30.1's submission was refused for it. (#713)

#### Development

- A version pull request that changes only the version and the changelog can merge without waiting for CI, once `.claude/version-check.sh` passes on a `main` whose CI passed. (#714)

## 0.30.1 - 2026-11-23

### Highlights

#### Maintenance

- This release sends the web clipper extension 0.1.3 to Mozilla Add-ons as a listed add-on.

### Changes

#### Desktop

- The web clipper extension 0.1.3, the same as 0.1.2, for Mozilla Add-ons' first listed version: 0.1.2 went there unlisted too, which can't be changed. (#709)

#### Releases and packaging

- The release gives Mozilla Add-ons the web clipper's categories, Bookmarks and Other, which a listed version needs as well as its license. (#709)

## 0.30.1-beta.1 - 2026-11-23

### Highlights

#### Maintenance

- The web clipper extension 0.1.3, which the stable release sends to Mozilla Add-ons as a listed add-on.

### Changes

#### Desktop

- The web clipper extension 0.1.3, the same as 0.1.2, for Mozilla Add-ons' first listed version: 0.1.2 went there unlisted too, which can't be changed. (#709)

#### Releases and packaging

- The release gives Mozilla Add-ons the web clipper's categories, Bookmarks and Other, which a listed version needs as well as its license. (#709)

## 0.30.0 - 2026-11-22

### Highlights

#### Features

- Tasks ticked while reading a page offline show at once, wait on the device through a reload, and publish as one version once you’re back online. The page says they wait, with **Undo**.

#### Fixes

- A task ticked just as the connection drops waits on the device like any other offline tick, rather than staying unsaved, and ticking a task no longer ticks a box in a code block that now sits where it was.
- A task ticked on a page another tab changed meanwhile is left out, saying so, rather than ticking whatever task moved into its place.
- On phones, the **Offline** pill no longer covers the spaces in the navigation drawer, and picking a space there, from the app’s rail or a plugin’s, keeps the drawer open on its pages.
- In live editing, typing done as you leave a session is saved once rather than twice, and **Publish** pressed while leaving publishes what you typed.
- A mark such as bold that starts or ends at a space inside code no longer makes the page reopen in source mode after the visual editor saves it.
- Offline, a screenshot clip cut short by locking the vault is saved again with its screenshot once you unlock, rather than without it.
- Unpublishing a page no longer fails, or makes someone’s save or publish of it fail, when both happen at the same moment.

#### UI polish

- In the desktop app, the **Offline** pill shows in the titlebar rather than on the rail.

### Changes

#### App

- Plugins: on phones, a plugin drawing the rail that opens a space with `host.app.navigate` keeps the navigation drawer open on that space's pages, as the app's own rail does. (#702)
- Offline: a task ticked just as the connection drops, before the app has noticed, waits on the device like any other offline tick, rather than staying unsaved. Ticking a task in a page no longer ticks a box in a code block that now sits where the task was, and reading a long checklist no longer parses the whole page for each tick. (#705)
- Offline: tasks ticked while reading, then published once you're back online, show in history as ticked, as those published online do. **Undo** and a tick's save can no longer half-happen when another tab changes the page at the same moment, and a tick made on a page another tab changed meanwhile is left out, saying so, rather than ticking whatever task moved into its place. A draft you published yourself is no longer shown as ticks waiting. (#704)
- Offline: tasks ticked while reading a page show at once and wait on the device as its draft, through a reload, and publish as one version once you're back online. The page says they wait, with **Undo**, and the draft opens with them. If someone changed the page meanwhile, the usual prompt offers **Merge…**. (#701)
- Offline: the **Offline** pill shows in the desktop app's titlebar rather than on the rail, and on phones only in the top bar, no longer over the spaces in the navigation drawer. A wide browser keeps it at the top of the rail. On phones, picking a space in the navigation drawer keeps the drawer open on that space's pages, rather than closing it before one can be picked. (#696)
- Live editing: typing done while the app leaves a session is saved once, rather than as two identical drafts, and so is typing done while a draft’s first save waits to start. Typing done while leaving that overlaps the latest draft waits for **Merge…** rather than being saved first, and **Publish** pressed while leaving waits for what the session held to be saved. (#686)
- Visual editor: a mark that starts or ends at a space inside code, such as bold over `` ` e` `` in the code `` ` e ` ``, keeps that space, so the code is no longer written as a code span of only the space beside the rest, and the page no longer reopens in source mode once it's saved. (#683)

#### Desktop

- Browser clipping, offline: a screenshot clip whose screenshot went in just as the vault locked, before the draft showing it saved, waits for the unlock and is saved again with it, rather than being said saved without it. A text clip's images a lock stopped are said skipped, and stay links. Any change written into this device's queue after a lock now fails rather than being said kept. (#684)

#### Server

- Unpublishing a page no longer fails, or makes someone's save, publish or public link on that page fail, when they happen at the same moment. (#680)

#### Development

- CI: the web app's browser tests run on four runners rather than one, the live tests on one and the rest split across three, cutting a whole run from 16–19 minutes to about 7–11. (#690)

## 0.30.0-beta.2 - 2026-11-22

### Highlights

#### Features

- Tasks ticked while reading a page offline show at once, wait on the device through a reload, and publish as one version once you’re back online. The page says they wait, with **Undo**.

#### Fixes

- A task ticked just as the connection drops waits on the device like any other offline tick, rather than staying unsaved, and ticking a task no longer ticks a box in a code block that now sits where it was.
- A task ticked on a page another tab changed meanwhile is left out, saying so, rather than ticking whatever task moved into its place.
- On phones, the **Offline** pill no longer covers the spaces in the navigation drawer, and picking a space there, from the app’s rail or a plugin’s, keeps the drawer open on its pages.

#### UI polish

- In the desktop app, the **Offline** pill shows in the titlebar rather than on the rail.

### Changes

#### App

- Plugins: on phones, a plugin drawing the rail that opens a space with `host.app.navigate` keeps the navigation drawer open on that space's pages, as the app's own rail does. (#702)
- Offline: a task ticked just as the connection drops, before the app has noticed, waits on the device like any other offline tick, rather than staying unsaved. Ticking a task in a page no longer ticks a box in a code block that now sits where the task was, and reading a long checklist no longer parses the whole page for each tick. (#705)
- Offline: tasks ticked while reading, then published once you're back online, show in history as ticked, as those published online do. **Undo** and a tick's save can no longer half-happen when another tab changes the page at the same moment, and a tick made on a page another tab changed meanwhile is left out, saying so, rather than ticking whatever task moved into its place. A draft you published yourself is no longer shown as ticks waiting. (#704)
- Offline: tasks ticked while reading a page show at once and wait on the device as its draft, through a reload, and publish as one version once you're back online. The page says they wait, with **Undo**, and the draft opens with them. If someone changed the page meanwhile, the usual prompt offers **Merge…**. (#701)
- Offline: the **Offline** pill shows in the desktop app's titlebar rather than on the rail, and on phones only in the top bar, no longer over the spaces in the navigation drawer. A wide browser keeps it at the top of the rail. On phones, picking a space in the navigation drawer keeps the drawer open on that space's pages, rather than closing it before one can be picked. (#696)

#### Development

- CI: the web app's browser tests run on four runners rather than one, the live tests on one and the rest split across three, cutting a whole run from 16–19 minutes to about 7–11. (#690)

## 0.30.0-beta.1 - 2026-11-20

### Highlights

#### Fixes

- In live editing, typing done as you leave a session is saved once rather than twice, and **Publish** pressed while leaving publishes what you typed.
- A mark such as bold that starts or ends at a space inside code no longer makes the page reopen in source mode after the visual editor saves it.
- Offline, a screenshot clip cut short by locking the vault is saved again with its screenshot once you unlock, rather than without it.
- Unpublishing a page no longer fails, or makes someone’s save or publish of it fail, when both happen at the same moment.

### Changes

#### App

- Live editing: typing done while the app leaves a session is saved once, rather than as two identical drafts, and so is typing done while a draft’s first save waits to start. Typing done while leaving that overlaps the latest draft waits for **Merge…** rather than being saved first, and **Publish** pressed while leaving waits for what the session held to be saved. (#686)
- Visual editor: a mark that starts or ends at a space inside code, such as bold over `` ` e` `` in the code `` ` e ` ``, keeps that space, so the code is no longer written as a code span of only the space beside the rest, and the page no longer reopens in source mode once it's saved. (#683)

#### Desktop

- Browser clipping, offline: a screenshot clip whose screenshot went in just as the vault locked, before the draft showing it saved, waits for the unlock and is saved again with it, rather than being said saved without it. A text clip's images a lock stopped are said skipped, and stay links. Any change written into this device's queue after a lock now fails rather than being said kept. (#684)

#### Server

- Unpublishing a page no longer fails, or makes someone's save, publish or public link on that page fail, when they happen at the same moment. (#680)

## 0.29.0 - 2026-11-20

### Highlights

#### Features

- The web clipper can clip text you select inside an embedded frame on the page, such as an embedded document or a comments box.
- When an edit you approve in the assistant overlaps changes made since it was proposed, as in a live session, **Merge…** opens over the chat instead of the edit being refused.

#### Fixes

- The web clipper’s **Choose an area** no longer closes the page’s open menus and popovers, and its screenshot shows the page as it was when you started dragging.
- When a page stops **Choose an area** from working, the clipper’s popup says so rather than waiting five minutes for an area.
- A clip cut short by a reload, or by locking the vault while its screenshot uploads, is no longer saved as two pages.
- **Import…** no longer fails when a folder it fills is shared while it runs.
- A page whose bold, italic, strikethrough, highlight or colour overlap only partly no longer reopens in source mode after the visual editor saves it.
- An image whose alt text has `==` no longer adds backslashes to the other `==` beside it.
- Coloured text inside a link is underlined in its own colour.
- In live editing, a keystroke typed just as the session ends stays on screen and is saved.
- In live editing, someone who typed nothing is no longer asked before leaving while others type.
- In live editing, adding a file while someone else’s app saves goes in rather than failing.
- A page saved by a newer version of WikiStow during a live session asks you to update the app, and leaves the session open for the others.

#### Optimizations

- In live editing, each keystroke in the source editor no longer does work for the whole page.

#### UI polish

- The visual editor’s **Comment** button is in the format toolbar, rather than floating over the page’s first lines.

### Changes

#### App

- **Import…** and `wikistow import` finish when the batch sent to make room for a folder is refused, as when the folder they fill is shared meanwhile, rather than failing with `not-found` on the folders inside it. The server's import batch holds a page that a create sent again already made, when the batch saves or publishes it, before the account's storage, as a single save does. (#669)
- The visual editor's **Comment** is in its format toolbar, after the attachment button, rather than floating above the selection, where it covered the toolbar's buttons over the page's first lines. It is dimmed while no text, or more than 500 characters, is selected, or while the focus is outside the editor and its toolbar. The page as read keeps its floating button. (#673)
- The visual editor's fidelity check reads each run of text by the marks on it, not by how they nest, as the editor's guard on each edit does: a page whose marks overlap only partly, such as `~~*a* b~~`, no longer stays in source mode once the editor writes them nested another way, or moves a mark off a space between them. Links still count one by one, so one written as two still differs. (#659)
- Visual editor: an image whose alt needs `==` escaped no longer makes the other `==` in its table row, list or paragraph escaped too, and a U+E003 in an image's alt, title or address stays as written rather than turning into `\=`. (#657)
- Text in a colour just inside a link is underlined in its colour, in the reader and on public pages, as the visual editor shows it, rather than in the link's colour. The highlight and text colour marks refuse a colour the theme doesn't have. (#655)
- The assistant's approved edit that overlaps what changed on the page since it was proposed, as in a live session, opens **Merge…** over the chat, with the assistant's edit on one side and the live page on the other, rather than being refused as stale. A choice made there is kept if the page moves on again before it saves, and Cancel leaves the proposal waiting. An approved edit to a page that left its share since is refused, even just before it saves. (#660)
- Live editing: a keystroke typed just as a session ends stays on screen and is saved, in split mode too. The source editor's work for each keystroke is now that of the change, not of the whole page, and others' carets are found in the text only when they move or a change is at them. Someone who typed nothing in a session is no longer asked before leaving while others type. (#662)
- Live editing: adding a file while another app saves goes in on the newer draft rather than failing, and never over typing that went in meanwhile. A session's drafts name, as who edited, only those who edited since the page's latest publication. Something saved by a newer version of WikiStow says to update the app and edits outside the session, leaving it open for the others. (#663, #664)

#### Desktop

- Web clipper, **Choose an area**: the screenshot is taken as the drag starts, so the area shows the page as the person saw it, not as it changed once the overlay went, and the overlay's backdrop is never in it. The overlay no longer closes the page's open menus and popovers or takes its focus, and keys do nothing in the page while choosing. A page that takes the overlay off or hides it makes the popup say so, rather than asking for an area for 5 minutes. An area let go just inside the 5 minutes is kept. (#674)
- Web clipper: text selected inside an embedded frame, such as an embedded document or comments, can be clipped from the popup's Selection, the context menu's **Send selection** and the shortcut, with the tab's address and title. Of several frames with a selection, the one the focus is in is taken. In Chrome, `activeTab` doesn't reach a frame from another site, so text selected there still can't be clipped: **Send selection** says so rather than sending the link. (#675)
- Browser clipping: a clip whose saving a reload or a crash cut short, just as its page was made, finishes that page rather than making a second, as the app keeps the page's ID before making it. A screenshot clip a lock cut short during its upload puts the page made without the screenshot in the trash once unlocked, rather than leaving it beside the one with it. (#671)

#### Development

- The browser tests start the live project's HTTPS server, which needs `openssl` and a second database, only when the live project runs, so `--project chromium` leaves it out. (#656)

## 0.29.0-beta.2 - 2026-11-19

### Highlights

#### Features

- The web clipper can clip text you select inside an embedded frame on the page, such as an embedded document or a comments box.

#### Fixes

- The web clipper’s **Choose an area** no longer closes the page’s open menus and popovers, and its screenshot shows the page as it was when you started dragging.
- When a page stops **Choose an area** from working, the clipper’s popup says so rather than waiting five minutes for an area.
- A clip cut short by a reload, or by locking the vault while its screenshot uploads, is no longer saved as two pages.
- **Import…** no longer fails when a folder it fills is shared while it runs.

#### UI polish

- The visual editor’s **Comment** button is in the format toolbar, rather than floating over the page’s first lines.

### Changes

#### App

- **Import…** and `wikistow import` finish when the batch sent to make room for a folder is refused, as when the folder they fill is shared meanwhile, rather than failing with `not-found` on the folders inside it. The server's import batch holds a page that a create sent again already made, when the batch saves or publishes it, before the account's storage, as a single save does. (#669)
- The visual editor's **Comment** is in its format toolbar, after the attachment button, rather than floating above the selection, where it covered the toolbar's buttons over the page's first lines. It is dimmed while no text, or more than 500 characters, is selected, or while the focus is outside the editor and its toolbar. The page as read keeps its floating button. (#673)

#### Desktop

- Web clipper, **Choose an area**: the screenshot is taken as the drag starts, so the area shows the page as the person saw it, not as it changed once the overlay went, and the overlay's backdrop is never in it. The overlay no longer closes the page's open menus and popovers or takes its focus, and keys do nothing in the page while choosing. A page that takes the overlay off or hides it makes the popup say so, rather than asking for an area for 5 minutes. An area let go just inside the 5 minutes is kept. (#674)
- Web clipper: text selected inside an embedded frame, such as an embedded document or comments, can be clipped from the popup's Selection, the context menu's **Send selection** and the shortcut, with the tab's address and title. Of several frames with a selection, the one the focus is in is taken. In Chrome, `activeTab` doesn't reach a frame from another site, so text selected there still can't be clipped: **Send selection** says so rather than sending the link. (#675)
- Browser clipping: a clip whose saving a reload or a crash cut short, just as its page was made, finishes that page rather than making a second, as the app keeps the page's ID before making it. A screenshot clip a lock cut short during its upload puts the page made without the screenshot in the trash once unlocked, rather than leaving it beside the one with it. (#671)

## 0.29.0-beta.1 - 2026-11-19

### Highlights

#### Features

- When an edit you approve in the assistant overlaps changes made since it was proposed, as in a live session, **Merge…** opens over the chat instead of the edit being refused.

#### Fixes

- A page whose bold, italic, strikethrough, highlight or colour overlap only partly no longer reopens in source mode after the visual editor saves it.
- An image whose alt text has `==` no longer adds backslashes to the other `==` beside it.
- Coloured text inside a link is underlined in its own colour.
- In live editing, a keystroke typed just as the session ends stays on screen and is saved.
- In live editing, someone who typed nothing is no longer asked before leaving while others type.
- In live editing, adding a file while someone else’s app saves goes in rather than failing.
- A page saved by a newer version of WikiStow during a live session asks you to update the app, and leaves the session open for the others.

#### Optimizations

- In live editing, each keystroke in the source editor no longer does work for the whole page.

### Changes

#### App

- The visual editor's fidelity check reads each run of text by the marks on it, not by how they nest, as the editor's guard on each edit does: a page whose marks overlap only partly, such as `~~*a* b~~`, no longer stays in source mode once the editor writes them nested another way, or moves a mark off a space between them. Links still count one by one, so one written as two still differs. (#659)
- Visual editor: an image whose alt needs `==` escaped no longer makes the other `==` in its table row, list or paragraph escaped too, and a U+E003 in an image's alt, title or address stays as written rather than turning into `\=`. (#657)
- Text in a colour just inside a link is underlined in its colour, in the reader and on public pages, as the visual editor shows it, rather than in the link's colour. The highlight and text colour marks refuse a colour the theme doesn't have. (#655)
- The assistant's approved edit that overlaps what changed on the page since it was proposed, as in a live session, opens **Merge…** over the chat, with the assistant's edit on one side and the live page on the other, rather than being refused as stale. A choice made there is kept if the page moves on again before it saves, and Cancel leaves the proposal waiting. An approved edit to a page that left its share since is refused, even just before it saves. (#660)
- Live editing: a keystroke typed just as a session ends stays on screen and is saved, in split mode too. The source editor's work for each keystroke is now that of the change, not of the whole page, and others' carets are found in the text only when they move or a change is at them. Someone who typed nothing in a session is no longer asked before leaving while others type. (#662)
- Live editing: adding a file while another app saves goes in on the newer draft rather than failing, and never over typing that went in meanwhile. A session's drafts name, as who edited, only those who edited since the page's latest publication. Something saved by a newer version of WikiStow says to update the app and edits outside the session, leaving it open for the others. (#663, #664)

#### Development

- The browser tests start the live project's HTTPS server, which needs `openssl` and a second database, only when the live project runs, so `--project chromium` leaves it out. (#656)

## 0.28.0 - 2026-11-19

### Highlights

#### Features

- A plugin’s script blocks can show a toggle, a menu of choices, a date picker or a slider, each able to set one of the page’s properties.
- Plugins can put a widget inside a sentence: a toggle, a menu, a slider or a date in a line of text that shows and sets one of the page’s properties, in the editor and while reading.

#### Fixes

- In a query table, a date copied from a cell into `where` now matches its row, a day alone matches the whole day, and `<=` takes in all of the day written.
- Search no longer shows a change waiting on this device after you discard it, and keeps showing what you typed into one while it waits.
- **By meaning** no longer lists pages found for an earlier query when a search fails.
- A draft’s **By meaning** snippet starts at the top of the page while its earlier version stands in, rather than mid-word.
- Search by meaning keeps the vectors it made before you lock the vault or close the tab, and no longer keeps vectors made from text typed offline as the version’s own.

#### Optimizations

- Opening the command palette no longer starts the search-by-meaning model, and typing no longer scans every page’s vectors again at each key.

#### Maintenance

- The desktop app runs on Electron 44.11.5.

### Changes

#### App

- Script blocks take `boolean`, `choice` and `date` fields, and number fields drawn as a slider (`slider`, `step`), bound to a property or written to their fence line. An app older than them refuses such a block, naming the field, and this app says a field kind it doesn't know may need a newer WikiStow. The calculator example has a `stay` block using all four. (#648)
- Query tables: a date cell shows as `where` reads it back, a time in your zone with its offset (`2026-11-13 20:30 +11:00`), so a cell copied into `where: saved = …` matches its row. `<=` and `>` compare with the end of the day or minute a date is written to, so `saved <= 2026-11-13` includes all of that day, and `saved > 2026-11-13` starts the next. A public copy's **saved** cells read `+00:00` rather than `UTC`. (#651)
- Query tables: `=` and `!=` take a date to the precision it is written with, so `where: saved = 2026-11-13T09:30Z` matches the time a **saved** cell shows, and a day alone the whole day, for date properties too. A public copy's table takes the copied page's own time from the server rather than this device's clock. The `vault-tables` example has tests of its own. (#647)
- Plugins' inline spans get the page's `properties` and `setProperty`, under a block's rules: the person's edit in the editor, and while reading for an editor who can publish, published with the page's other changes as one labelled version. While reading, a span sets properties only. Scripts can declare spans with `host.inline.register({ type, field })`, one field the app draws in the line, bound to the property the span's text names, else the field's own. An app older than them refuses such a script. The page-tools example has a `done` toggle and a `status` menu, and its `rating` stars can set the page's `rating`. (#650)
- The `vault-tables` example sends Dataview's `date(2026-11-14)` as the moment that day starts, as Dataview compares it, so `WHERE file.mtime > date(2026-11-14)` lists pages saved later on the 14th. (#652)
- Search by meaning: a draft shown at unlock waits out its 30 s pause before it's embedded, vectors made from text typed offline are never kept as the version's own, and what the queue made since its last write is kept before a lock and as the page is left. (#640)
- Online, search, query tables and plugin rows stop showing a change waiting on the device once you discard it. They also keep showing what you typed into one while it waits, where they sometimes went back to the server's version. (#642)
- With a plugin drawing search's results, the search box names only the lists it shows, **By meaning** below the plugin's view among them, for screen readers. (#643)
- Search by meaning scans the vectors once a query rather than at each key, lists nothing by meaning after a query fails instead of the last query's pages, and starts the model only once a search for pages starts, not for the command palette. A model that failed to load isn't tried again for a minute, a tab without the queue doesn't open the kept vectors again unless they changed, and a draft's **By meaning** snippet starts at the page's top while the version before stands in. (#641)

#### Releases and packaging

- Electron 44.11.5, from 44.11.4.

## 0.28.0-beta.1 - 2026-11-18

### Highlights

#### Features

- A plugin’s script blocks can show a toggle, a menu of choices, a date picker or a slider, each able to set one of the page’s properties.
- Plugins can put a widget inside a sentence: a toggle, a menu, a slider or a date in a line of text that shows and sets one of the page’s properties, in the editor and while reading.

#### Fixes

- In a query table, a date copied from a cell into `where` now matches its row, a day alone matches the whole day, and `<=` takes in all of the day written.

### Changes

#### App

- Script blocks take `boolean`, `choice` and `date` fields, and number fields drawn as a slider (`slider`, `step`), bound to a property or written to their fence line. An app older than them refuses such a block, naming the field, and this app says a field kind it doesn't know may need a newer WikiStow. The calculator example has a `stay` block using all four. (#648)
- Query tables: a date cell shows as `where` reads it back, a time in your zone with its offset (`2026-11-13 20:30 +11:00`), so a cell copied into `where: saved = …` matches its row. `<=` and `>` compare with the end of the day or minute a date is written to, so `saved <= 2026-11-13` includes all of that day, and `saved > 2026-11-13` starts the next. A public copy's **saved** cells read `+00:00` rather than `UTC`. (#651)
- Query tables: `=` and `!=` take a date to the precision it is written with, so `where: saved = 2026-11-13T09:30Z` matches the time a **saved** cell shows, and a day alone the whole day, for date properties too. A public copy's table takes the copied page's own time from the server rather than this device's clock. The `vault-tables` example has tests of its own. (#647)
- Plugins' inline spans get the page's `properties` and `setProperty`, under a block's rules: the person's edit in the editor, and while reading for an editor who can publish, published with the page's other changes as one labelled version. While reading, a span sets properties only. Scripts can declare spans with `host.inline.register({ type, field })`, one field the app draws in the line, bound to the property the span's text names, else the field's own. An app older than them refuses such a script. The page-tools example has a `done` toggle and a `status` menu, and its `rating` stars can set the page's `rating`. (#650)
- The `vault-tables` example sends Dataview's `date(2026-11-14)` as the moment that day starts, as Dataview compares it, so `WHERE file.mtime > date(2026-11-14)` lists pages saved later on the 14th. (#652)

## 0.27.3-beta.1 - 2026-11-18

### Highlights

#### Fixes

- Search no longer shows a change waiting on this device after you discard it, and keeps showing what you typed into one while it waits.
- **By meaning** no longer lists pages found for an earlier query when a search fails.
- A draft’s **By meaning** snippet starts at the top of the page while its earlier version stands in, rather than mid-word.
- Search by meaning keeps the vectors it made before you lock the vault or close the tab, and no longer keeps vectors made from text typed offline as the version’s own.

#### Optimizations

- Opening the command palette no longer starts the search-by-meaning model, and typing no longer scans every page’s vectors again at each key.

### Changes

#### App

- Search by meaning: a draft shown at unlock waits out its 30 s pause before it's embedded, vectors made from text typed offline are never kept as the version's own, and what the queue made since its last write is kept before a lock and as the page is left. (#640)
- Online, search, query tables and plugin rows stop showing a change waiting on the device once you discard it. They also keep showing what you typed into one while it waits, where they sometimes went back to the server's version. (#642)
- With a plugin drawing search's results, the search box names only the lists it shows, **By meaning** below the plugin's view among them, for screen readers. (#643)
- Search by meaning scans the vectors once a query rather than at each key, lists nothing by meaning after a query fails instead of the last query's pages, and starts the model only once a search for pages starts, not for the command palette. A model that failed to load isn't tried again for a minute, a tab without the queue doesn't open the kept vectors again unless they changed, and a draft's **By meaning** snippet starts at the page's top while the version before stands in. (#641)

## 0.27.2 - 2026-11-18

### Highlights

#### Maintenance

- This release sends the web clipper extension to Mozilla Add-ons as a listed add-on.

### Changes

#### Desktop

- The web clipper extension 0.1.2, the same as 0.1.1, for Mozilla Add-ons' first listed version: 0.1.1 went there unlisted, which can't be changed. (#639)

#### Releases and packaging

- The release gives Mozilla Add-ons the web clipper's license, MIT, which a listed version needs. (#638)

## 0.27.1 - 2026-11-18

### Highlights

#### Maintenance

- This release sends the web clipper extension to the Chrome Web Store and Mozilla Add-ons. It appears in each store once that store approves it.

### Changes

#### Desktop

- The web clipper extension 0.1.1, the first for the stores: its Firefox build no longer names Firefox for Android, which can't clip, so Mozilla Add-ons offers it for desktop Firefox only. (#634)

#### Releases and packaging

- Electron 44.11.4, from 44.11.3.
- The release signs in to the Chrome Web Store through workload identity federation, with no service account key to keep. (#635)

## 0.27.0 - 2026-11-17

### Highlights

#### Fixes

- Browser clipping no longer says WikiStow is starting while a diagram or a plugin loads on the page you have open.
- Browser clipping works in Firefox on Ubuntu, which installs it as a snap.
- Removing WikiStow with Homebrew no longer asks for an administrator password.

#### Maintenance

- The desktop app is ready for the web clipper from the Chrome Web Store and Mozilla Add-ons, which aren't listed yet.

### Changes

#### Desktop

- The desktop app trusts the web clipper's Firefox add-on, `web-clipper@wikistow.skint007.github.io`, so Firefox can start its helper once the add-on is on Mozilla Add-ons. (#619)
- The desktop app trusts the web clipper from the Chrome Web Store, `chrome-extension://gldgjbchfcmlbbmjbgmamconolliokpj/`, for Chrome, Edge and Brave. CI's builds carry `chrome-keyed`, an unpacked copy with the store's ID, for checks by hand. (#623)
- The app tells the web clipper it is starting only while its own page loads, not while a plugin's or a diagram's frame does, so a clip no longer waits, or asks where to go, at such a moment. (#618)
- The desktop app writes Firefox's host manifest when only the Ubuntu snap's profile folder, `~/snap/firefox/common/.mozilla`, exists: the snap never makes `~/.mozilla`, but its portal reads `~/.mozilla/native-messaging-hosts`. ADR 0017 records what the hand checks found on Ubuntu 24.04 and 26.04. (#626)
- The web clipper extension, not yet in the stores: with **Whichever is open**, a ready app that speaks the extension's protocol wins over an older one; text selected in a text box isn't offered as **Selection**; the popup shows at once on a page still loading, offering **Link** until the page answers; a quick send while a clip waits only flashes `!`; in Firefox, the send shortcut opens the popup when the background has forgotten the folder; the popup keeps saying **Opening WikiStow…** while the app starts, and a waiting clip's wording follows the app's state. (#621)
- The web clipper extension's send shortcut is Alt+Shift+Y, since Firefox on Windows takes Alt+Shift+S for its History menu. (#628)

#### Releases and packaging

- Each release carries the web clipper's source zip for Mozilla Add-ons, which CI checks builds the Firefox add-on byte for byte. `CLIPPER_CHROME_KEY` builds a Chrome copy with the store's ID, for checks by hand. The store listings' text and pictures are in `docs/web-clipper-store-listing.md`. (#619)
- A stable release that raises the web clipper's version sends it to the Chrome Web Store and submits it to Mozilla Add-ons, once the `stores` environment holds their keys; until then it warns and sends nothing. (#620)
- The Homebrew cask deletes the web clipper's manifests as the person, without `sudo`, so `brew uninstall --cask wikistow` asks for no password and works without a terminal. It does this with an uninstall step, as Homebrew 7 asks, instead of the deprecated Ruby hook. (#629, #632)

#### Development

- The project board holds where work stands, including what waits on Scott: `node scripts/board.ts` files, starts, asks and drops cards, and `board check` finds what's out of step. (#605, #611)
- ADR 0017 records the store decisions and how the Firefox shortcut acts, and ADR 0015 and the protocol accept that a live fold may bring back text the session deleted (#542). (#616, #617, #622)

## 0.27.0-beta.2 - 2026-11-16

### Highlights

#### Fixes

- Browser clipping works in Firefox on Ubuntu, which installs it as a snap.
- The web clipper’s send shortcut is now Alt+Shift+Y, since Firefox on Windows opens its History menu on Alt+Shift+S.
- Removing WikiStow with Homebrew no longer asks for an administrator password.

### Changes

#### Desktop

- The desktop app writes Firefox's host manifest when only the Ubuntu snap's profile folder, `~/snap/firefox/common/.mozilla`, exists: the snap never makes `~/.mozilla`, but its portal reads `~/.mozilla/native-messaging-hosts`. ADR 0017 records what the hand checks found on Ubuntu 24.04 and 26.04. (#626)
- The web clipper extension, not yet in the stores: the send shortcut is Alt+Shift+Y, since Firefox on Windows takes Alt+Shift+S for its History menu. (#628)

#### Releases and packaging

- The Homebrew cask deletes the web clipper's manifests as the person, without `sudo`, so `brew uninstall --cask wikistow` asks for no password and works without a terminal. (#629)

## 0.27.0-beta.1 - 2026-11-16

### Highlights

#### Fixes

- Browser clipping no longer says WikiStow is starting while a diagram or a plugin loads on the page you have open.

#### Maintenance

- The desktop app is ready for the web clipper from the Chrome Web Store and Mozilla Add-ons, which aren't listed yet.

### Changes

#### Desktop

- The desktop app trusts the web clipper's Firefox add-on, `web-clipper@wikistow.skint007.github.io`, so Firefox can start its helper once the add-on is on Mozilla Add-ons. (#619)
- The desktop app trusts the web clipper from the Chrome Web Store, `chrome-extension://gldgjbchfcmlbbmjbgmamconolliokpj/`, for Chrome, Edge and Brave. CI's builds carry `chrome-keyed`, an unpacked copy with the store's ID, for checks by hand. (#623)
- The app tells the web clipper it is starting only while its own page loads, not while a plugin's or a diagram's frame does, so a clip no longer waits, or asks where to go, at such a moment. (#618)
- The web clipper extension, not yet in the stores: with **Whichever is open**, a ready app that speaks the extension's protocol wins over an older one; text selected in a text box isn't offered as **Selection**; the popup shows at once on a page still loading, offering **Link** until the page answers; a quick send while a clip waits only flashes `!`; in Firefox, Alt+Shift+S opens the popup when the background has forgotten the folder; the popup keeps saying **Opening WikiStow…** while the app starts, and a waiting clip's wording follows the app's state. (#621)

#### Releases and packaging

- Each release carries the web clipper's source zip for Mozilla Add-ons, which CI checks builds the Firefox add-on byte for byte. `CLIPPER_CHROME_KEY` builds a Chrome copy with the store's ID, for checks by hand. The store listings' text and pictures are in `docs/web-clipper-store-listing.md`. (#619)
- A stable release that raises the web clipper's version sends it to the Chrome Web Store and submits it to Mozilla Add-ons, once the `stores` environment holds their keys; until then it warns and sends nothing. (#620)

#### Development

- The project board holds where work stands, including what waits on Scott: `node scripts/board.ts` files, starts, asks and drops cards, and `board check` finds what's out of step. (#605, #611)
- ADR 0017 records the store decisions and how the Firefox shortcut acts, and ADR 0015 and the protocol accept that a live fold may bring back text the session deleted (#542). (#616, #617, #622)

## 0.26.0 - 2026-11-15

### Highlights

#### Upgrade notes

- To edit pages live in a browser, serve WikiStow over HTTP/2, as Operations, Serve over HTTP/2 says. The desktop app needs nothing.

#### Features

- Plugins can say which devices they work on: the desktop app, a computer’s browser and a phone. The library and the install dialog show it as tags, Works on this phone lists only the plugins that work there, and installing one where it says it doesn’t work warns first.
- Plugins can list pages by their properties, and draw an imported vault’s dataview blocks. Settings → Plugins shows which plugin draws each kind of code block.
- Put pages and folders in an order of your own: drag one between two rows, or use Move up and Move down in its menu. Everyone who sees the folder sees the same order, and Sort by name puts it back.
- Give plugins’ commands keyboard shortcuts in Settings → Plugins. Plugins can now split and merge notes: they can move pages to the trash once you agree, asked once for them all, save many pages at a time, and point links at a heading that moved to its new page.
- Search finds pages by what they mean, not only by their words: “trip to the coast” finds your page about a beach holiday. Below the pages with your words, **By meaning** lists up to five others close in meaning. It runs on your device, and nothing you search for or write leaves it. It’s on in the desktop app; in a computer’s browser, turn it on in Settings → Pages, with Keep for offline on Every page.
- Highlight text, as Obsidian’s `==text==`, with **Highlight** in the visual editor’s toolbar or Ctrl+Shift+H, and give text or a highlight one of the theme’s six colours from the menu beside it. Imported Obsidian notes show their highlights, and a colour plugin’s colours as the nearest of the six.
- Edit a page together, live, in source mode or the visual editor: everyone with its draft open types into one copy, sees the others’ typing as it comes, their carets (in the visual editor, a bar beside the block each person is in) and their initials in the toolbar, and nobody meets a conflict. One app saves for everyone, and each shows All changes saved once a saved draft holds its typing. Browsers need the server behind HTTP/2 for it (Operations, Serve over HTTP/2).
- Saves made outside a live session, by an agent, the CLI, the chat assistant, a folder table or an older app, go into it while people type, instead of ending it. Where one changed what someone was typing, their text stays, and the page says so, with **Review** to choose part by part. Restoring a version from History, and links following a renamed page, happen in the session too.
- Publishing while others edit a page live publishes it as you saw it when you pressed **Publish**, never what someone typed a moment later. **Publish** says who else is editing, and the others' app waits a few seconds to save so the page stays put while it goes out.
- Typing nobody saved when a live session ended, as when a tab closed just as access to the page changed, is saved by the next person to open the draft, who's told so.
- Going offline in a live session loses nothing. A short break picks up where it left off. After a longer one, or with a change saved on this device, what you typed goes back in when you're back, by paragraph, and only what you typed: **Merge…** comes up only where it overlaps what others changed meanwhile.

#### Fixes

- Removing someone from a shared folder no longer waits while they keep saving on several pages at once.

#### Optimizations

- Importing notes is several times faster over a slow connection: it sends folders and pages in batches, up to ten pages a request, where it used to send about eight requests a page.

### Changes

#### App

- A plugin's manifest can name the devices it works on, `platforms`: the desktop app, a browser on a computer and a phone (wherever the app shows its phone layout), each `full`, `partial` or `none`, with a short note. The library and the approval dialog show it as tags, such as **Desktop app only** or **Phone partial**, or **Devices not stated**. **Works on this phone** (or this browser, or this desktop app) in the library lists only the plugins that say they work there. Installing one on a device it says it doesn't work on warns, then installs. A plugin that registers a view in `app.titlebar`, which only the desktop app has, warns at upload, on each workshop build and in `wikistow-plugin build` when it says it works fully in a browser or on a phone, or not in the desktop app. The workshop's assistant sets the field. The library lists versions with `platforms` only to apps that send `manifest=4`. (#407)
- **Import…** and `wikistow import` send about a third as many requests: 2 for a page whose note names no other note or file, 3 for one that links, and 2 for an attachment, down from about 8 and 3. Where to write is asked once a folder, a page is published from the draft just saved, and each attachment's copy for readers is sealed from the file read rather than downloaded again, two attachments at a time. Each change goes with an idempotency key and is sent again when its answer is lost, so nothing is made twice. 100 notes at a 300 ms round trip took 107 s instead of 280 s. (#410)
- **Import…** and `wikistow import` send folders and pages in batches: up to 100 folders, or 10 pages with their saves and publications, a request, each batch landing whole or not at all. 100 notes in 10 folders at a 300 ms round trip took 65 requests and 23 s, down from 318 and 103 s. Against a server without batches they import as before. (#482)
- Plugins can list pages by their properties. `host.pages.index(spaceId)` gives each page of a space they can read with its title, folder, tags and properties, and `host.pages.query({ spaceId, from, where, sort, limit })` lists what a `wikistow-query` block of those lines would. Both read your search index, never the pages again, and cover only the pages you gave the plugin. `index.changed` tells a plugin when that index changes, or its page access does. Scripts get them too. An app plugin can claim a bare fence language in its manifest's `fences`, such as `dataview`, so an imported vault's blocks are drawn by it: the approval dialog says so, and **Code blocks plugins draw** in Settings → Plugins shows which plugin draws each, with **Show as code** and **Use _plugin_**. Without the plugin they stay code. The library lists versions with `fences` only to apps that send `manifest=4`. A new example, `vault-tables`, draws a part of Dataview's `TABLE` and `LIST` queries. (#411)
- Each folder, and the top of a space, has one order, shared by everyone who sees it. A drop on the line between two rows puts a page or folder there: in its own folder it reorders, and in another it moves and lands there, with Ctrl to copy, Undo, and Ask before moving as before. A drop on a folder's row still moves it in, last. **Move up** and **Move down** are in each row's menu, and page rows have a ⋯ menu, so phones reach them. **Sort by name**, in a folder's menu or the space's for its top, lists it by name again. Folders and pages mix; something new, moved or copied in goes last, and a restore goes back to its place. The folder view, plugins' `pages.list` and `pages.tree`, `wikistow tree` and agents' `list_pages` list in the same order. Offline, a reorder waits on the device as one change to its folder. (#413)
- The visual editor writes again only the blocks you edit. The rest of the page keeps its own Markdown, byte for byte, where an edit used to rewrite every block in the editor's style. Text typed in the source in **Split**, and changes the app makes such as a renamed link, go into the visual editor a block at a time, and a long page's first edit no longer waits for the whole page to be read back (ADR 0015, step 2). (#417)
- Plugins split, merge and bulk-edit pages, as Obsidian's Note Refactor does. Settings → Plugins lists each running plugin's commands under **Shortcuts**, where **Set** takes the keys pressed next, kept on this device; keys the app, its editors, the desktop app's window or a browser already use are refused, saying whose they are, and so are another command's. The command palette shows them. `host.pages.trash(pages)` moves pages within the plugin's write access to the trash, in spaces you own, once you agree in one prompt listing every page, with Undo after. `host.pages.saveDrafts(changes)` saves up to 500 drafts as one of the plugin's 30 writes a minute, about one a second, each with its own result. `host.pages.relink(moves)` points the links to a page, or to one of its headings, at another page, in the pages linking there. A script's command or event isn't timed while one of these waits. A new example, `note-refactor`, splits the selection into a page and merges the pages it links to. (#428)

- The No going back marks (protocol section 6.8) as ADR 0015 needs them across a browser's tabs. An owner's app that rotates a share's keys, removes an owner or makes a group change that rotates raises its own mark to the version it made. Before it sends a rotation, an owner's removal, an ending or a move into or out of a share, it records the change as pending in its kept marks, waits for that to land, and tells its other tabs on a `BroadcastChannel` that carries nothing else; until the answer comes, no tab joins or sends in that share's live sessions. A change whose answer was lost stays pending until the app fetches the share again and sees which way it went. Tabs read the marks again before they write under, rotate from or move content into a share, and when another tab says it wrote them, and a cleared change never comes back. (#425)
- The draft view joins its page's live session (ADR 0015, step 6): the first editor to open the draft starts one, alone too, and the others join it, catching up from its latest snapshot. Each change goes out within a tenth of a second, sealed, and is taken in only once it passes protocol section 5.10's checks. One app, the visible one listed longest, saves the shared document as ordinary drafts carrying `wikistow.live`, renaming no link; another takes over when it leaves, hides its tab, or its saves fail, and any app saves after 20 s without one. **Saving…** shows until the head is a session draft that holds this app's typing and that it has compared with its own document; one that differs takes the session out of step and is saved over in the open. A file goes in through its uploader's own save. When the session ends, as at any change of access, each app saves what the head doesn't hold and joins the next one; one that meets a draft written from outside the session leaves it and meets today's conflict, with **Merge…**. While others are in the session the page shows in source mode, and a restore from History leaves the session first. Locking leaves at once and wipes the session key. Browsers join only over HTTP/2 or later; the desktop app always can. (#490)
- Highlights and the theme's colours in a page (#403). `==text==` reads as a highlight, by GFM's rules for `~~` with exactly two `=`, in the reader, the visual editor, public copies, and the source editor, which shows its text on the highlight's colour. A highlight in a colour, and coloured text, are HTML naming one of red, orange, yellow, green, blue and purple, `<mark data-color="red">` and `<span data-color="red">`; the sanitizer now keeps `<mark>`, and `data-color` on a span or mark only with one of those. Each is a new theme token, `--highlight`, `--highlight-*` and `--text-*`, set by every palette, 4.5:1 or better against text. The visual editor reads them as marks and writes them back as written, so highlights starting a line no longer keep a page in source mode, and marks around the same text read as the same in either order. Its toolbar has **Highlight**, Ctrl+Shift+H, beside **Highlight and text colour**, a menu of the six for a highlight and for text. Typed `==text==` becomes a highlight, and two `=` in text that could make one are written escaped. An Obsidian vault's styled spans and marks from Colored Text and Highlightr import as the nearest of the six. Public copies render again (reader version 4). (#457)
- In a live session, source mode is bound to the shared document's text (ADR 0015, step 6): on a page with CRLF line breaks positions are converted both ways, every change goes in between whole characters, and others' changes come in as small edits that Undo leaves alone. Others' carets and selections show in their colour with their name, and the toolbar shows who else has the draft open, by initials, with a count on phones. While others are editing, the page shows in source mode and Visual and Split wait. A restore from History leaves the session first. (#491)
- A draft saved from outside a live session is folded into it (ADR 0015, step 7): the saver takes the server's fold grant for it, merges it by block from the latest session draft it descends from, keeps the session's text where both changed a part, and saves the result on top of it, or, when the session changed nothing since, places it without a save. The parts that overlapped go into the document's `overlaps`, and so into the draft's `wikistow.overlaps`, and the page offers **Review** for them, counting a note only from the further join that held its grant or from the snapshot's person-signed draft; later changes may only narrow or delete one. A head the session's drafts descend from, one that descends from none of them, or one under other keys isn't folded: the app leaves, says so, and saves its own document over it where that is safe. The saver renames links in a save's own join, and a restore from History goes through the session as the restorer's change. An approved chat edit is merged onto a head that moved on since it was proposed, and a plugin's change of the open page made on an older draft is merged from it, each refused as before only where it overlaps. (#547)
- In a live session, the visual editor takes part too (ADR 0015, step 7), in place of turning to source mode once someone else comes. Its own edits go into the shared text as the blocks it changed, each the smallest change in characters from the text it last took in, carried by a character diff onto others' changes that reached the text but not the editor yet, every change between whole characters; they go out within 150 ms. Others' changes go in by block, those arriving within a tenth of a second together, its own unreported edit of the block first, the cursor mapped across them and out of Undo; a block a word is being composed in with an input method waits until the composition ends, and a change that reaches past its block is read whole, at most every second or twice as long as the last whole read took. When someone gives a block what it can't read back the same, the page turns to source mode, saying "Sam added something the visual editor can't show". In split, both sides show the shared text and each takes the other's changes as anyone's. Others' carets show as a bar in their colour beside the block they're in, and the person's caret goes out from the visual editor too, shown in source mode by name. (#571)
- Typing in a live session is put back by block (ADR 0015, step 7). Each app keeps what makes its acknowledged copy: the document as its join started, every change it took in from others, and its own updates by `seq`. So a base holding everything others typed and only some of its own can be built, and only what the person typed counts as theirs. An app that can't catch up or take part, or is provisional, merges its typing by block onto the draft head from a base holding, of its own, what the latest session draft it compared holds, and saves that; where it overlaps, **Merge…** starts from that base. A stream that breaks resumes with the same join, asking every 2 s; going offline breaks it at once, since one can hang rather than fail, and it counts as broken after 20 s without a line. Once a join has gone, its typing is kept on this device, held back from the queue, and put back on the next join from a base holding exactly what that newcomer's document placed of the old join's. A draft view with a change waiting on this device joins too: from the draft head, putting the change in by block from the base kept beside it (or the version it was based on), recording beside it the change it went in as, so it never goes in twice, and withdrawing it once a draft of the session the app compared holds it. While a tab or window is in a page's session, or on its way back into one, it holds a Web Lock named for the page, and the queue holds the page's draft change back. A document still **Saving…** after 10 s is kept on this device too, as is what leaving can't save, and a lock keeps it rather than asking. A publish waiting with a change put in isn't sent, and the page says so. In a session, files go to the server, never behind a change waiting here. (#548)
- Catching up from an ended live session (ADR 0015, step 7, the last part; ADR 0015 is now built). A session that ended with changes no draft holds is caught up by the next editor's app as it joins: it opens the ended session's record with every check a join makes, builds its document from its snapshot and messages, and checks it, once it has exactly the state of the draft the latest usable Saved notice names (from the position that notice covers up to the notice), against that draft, before saving anything. It takes the server's catch-up grant first, so one app at a time puts it in, saves on top of the head when the head is the session's latest draft, or else merges the ended document onto the head from the latest draft of the session in the head's signed chain, the head's text staying where both changed a part, and sends a Saved notice holding only what the session placed, so the server deletes it. The save is marked in `wikistow.live` with the session and the state it put in, naming the session draft it was checked against, so it counts as no session's draft and no later catch-up puts it in again. It refuses, saying why, when a later session saved since, the server served it cut back, or a draft of it in the chain can't be checked. While a catch-up may still pass, or another app holds its grant, no new session starts, for up to 11 minutes. An app whose keys no longer count for the ended session says its changes can't be recovered. (#601)
- Publishing in a live session (ADR 0015, decision 5). **Publish** takes its press at the click: the document's state and payload then, refused when the visual editor hadn't shown everything others typed yet. Its presence says it is publishing, and the saver holds its saves for up to 10 s, once each time and at most once a minute for each person, while the 20 s rule still saves. The press is saved, never caught up and saved on top, and published only while it is the head; if the head moves, a newer head is published only when it has exactly the pressed state and payload, and otherwise nothing is, and the page says the page changed meanwhile. The draft opened to publish is checked against the press too. **Publish** says who else is editing ("Sam is editing too"). (#601)
- Plugins' page rows, from `host.pages.index()` and `host.pages.query()`, say when the version they show was saved, as `updated`: the server's time for it, which its author didn't sign, or this device's clock for a version saved here. The search index, the versions kept on the device and the kept index hold it too. A version kept before times were is asked for again once online, and kept with its time. (#426)
- The search dialog lists pages by meaning, step 5 of ADR 0016 (#324). Below the word matches, which stay first and as they were, **By meaning** lists up to five other pages close in meaning, best first: each counted by its best passage, with that passage's start as its snippet, and only when it scores at least 0.5 and no more than 0.1 below the best listed. The query's words, without filters or quotes, are embedded in the model's worker once typing pauses for 150 ms, so typing never waits on it; `tag:` and property filters narrow both lists, and filters alone search words only. Up and Down move through both lists; a screen reader hears **By meaning** as the group's name. The status line counts both ("2 pages with these words · 3 more by meaning"), and while pages are left adds how far the vectors have got, without announcing it. Below a plugin's `search.results` the section is the app's own list. In a browser, a tab that isn't running the indexing reads the vectors the other kept, each time search opens, and embeds its queries in a worker of its own. The command palette is unchanged. (#472)
- Search and the command palette open when opened again right after Escape closed them. On a busy computer, a key or click just then could open nothing: Escape closed the dialog at once, but the app heard of it a moment later, after the key or click. (#433)

- A line given to the visual editor under a table, where the blank line after it went, shows as the table's last row, as reading the page does, from Split or a change the app makes. It showed as a second table, with an empty header and row, which the next edit wrote out in the editor's style. (#436)

- Query tables and plugins' queries can name `saved`, when the version listed was saved: `sort: saved desc` lists the pages saved last first, `show: saved` shows the time, in your time zone, and `where: saved > 2026-01-01` the pages saved since. A time not known yet sorts last and leaves its cell empty. `saved` is the time plugins' rows give as `updated`. It means the time, not a property of that name, so a query that named a property called `saved` now reads the time instead; a property named `updated` is like any other. A plugin's query also takes Dataview's `file.mtime` for it. The `vault-tables` example reads `SORT file.mtime DESC`, `WHERE file.mtime > date(…)` and a `file.mtime` column, and refuses `WHERE` or `SORT` on a property named `saved`. A public link's copy writes each listed publication's time, in UTC. Dates in queries now compare to the millisecond. (#461)
- Text typed offline over a page's draft is found by search, and shown in query tables and plugins' page rows, as typed. The index took it only over a published page: over a draft it named the same version, so the index kept the draft as it was before the edit. Once the page's space is listed again online, the index holds the page as the server has it, and a kept index never keeps what was typed as that version's text. Plugins hear `index.changed` for it. (#454)

#### Desktop

- The desktop app answers the web clipper's helper (ADR 0017, step 2, #406). The browser starts `wikistow-clip-host`, a small Go program installed beside the app, for the WikiStow extension through native messaging. It relays to the running app over a Unix socket in a folder only the person can open, or a named pipe on Windows, once both prove they hold the token in `clip-host.json`, a file only the person can read, and starts a closed app outside the browser's reach. At each launch the app writes the browsers' host manifests, per user, for the browsers it finds, naming only the published extensions. None is published yet, so a release writes none until each store holds the extension's ID; `--clip-extension` adds one for a launch, for testing. **Settings → Browser clipping**, on by default, turns it off, which closes the socket and deletes the manifests, and on Windows their `HKCU` keys. The app only answers so far: it saves no clip yet. (#432)

- Search by meaning indexes pages in the background, step 4 of ADR 0016 (#324). It's on by default in the desktop app with a keyring, and a computer's browser can turn it on in Settings → Pages. Both need **Keep for offline** on Every page, and phones don't get it yet. Once the search index is built, the app embeds each page it holds, most recently changed first, one passage at a time. It rests half as long as each passage took, and waits while a page opens or the index updates. A draft you're typing is embedded once its saves have paused for 30 s; until then the version before stands in. A new version embeds only the passages whose text changed. The vectors are kept sealed beside the search index, bound to the model and not the app's build. They open at unlock and leave memory at lock. They're deleted at sign-out, and when the setting goes off, which also deletes the browser's copy of the model. Settings says how far it has got ("By meaning: 340 of 1,200 pages so far"). Search uses them in step 5. (#450)
- The desktop app keeps search by meaning's vectors in a `meaning-index` file beside `search-index`, only with a trusted keyring, deleted at sign-out and at a new sign-in, through the bridge's `meaningIndex`, `keepMeaningIndex` and `dropMeaningIndex`. (#450)
- The desktop app saves the web clipper's clips as drafts (ADR 0017, step 4, #406). Each becomes a new page made with the page writer, so one made offline waits in the queue with its images: its HTML as Markdown pasting it would write, a link as its note, selection and link in plain text, with the properties `source`, `clipped`, `tags` and an article's `author`, and never others from frontmatter-like text in the clip. Main fetches the images itself and the page attaches them: no cookies or credentials, the page's origin as `Referer`, five redirects at most, each name checked as it's looked up and connected to as checked, nothing from this computer or the local network unless the clipped page is on one (by its address, or a local name such as `nas` or `wiki.lan` whose addresses are all local), raster types only by their bytes (not SVG), 24 MiB each, 50 and 100 MiB and two minutes a clip, one at a time. The extension hears the vault's real state: starting, signed out, locked or ready, and offline. A clip that comes while the app starts or is locked waits in memory until it's saved, the unlock page says so, and closing asks first; one whose folder can't take it any more asks where it goes. A notice says where each clip went, with **Open**, and Settings → Browser clipping lists this session's last ten while unlocked. The extension can search folders (50 matches and the five used last, only while unlocked) and open a draft clipped this session. One clip at a time, 30 a minute; 60 searches and 200 images a minute. (#447)

- The web clipper's browser extension, `apps/clipper` (ADR 0017, step 5, #406), for Chrome, Edge, Brave and Firefox, not in the stores yet. Its popup clips the tab as a **Link** with a note, the **Selection**, the **Article** Mozilla's Readability finds, or the **Whole page**, with its title and tags, to a folder found by name or used lately, and says when the desktop app is missing, closed (**Open WikiStow**), starting, signed out, locked or offline; after a save, **Saved to** the folder with **Open in WikiStow**, and a check on its button. It sends what the page shows, leaving out what the page hides, with each image the one shown and every address absolute. **Send link to WikiStow** and **Send selection to WikiStow** in the context menu, and Alt+Shift+S, send to the session's last folder, opening a closed app first. It asks only for `nativeMessaging`, `activeTab`, `scripting`, `contextMenus` and `storage`, sends only to the desktop app on the same computer, and keeps on disk only which app to use, stable or beta ([privacy](docs/web-clipper-privacy.md)). (#478)
- The web clipper takes screenshots (ADR 0017, step 6, #406). The popup's **Visible area** sends the browser's own PNG of the tab as shown; **Choose an area** closes the popup and puts an overlay over the page, in its top layer, to drag out a rectangle (Escape cancels), which the extension cuts from the tab's screenshot, matching what was drawn on a high-DPI screen, at any zoom and scrolled. Each goes inside the clip as base64, within its 48 MiB. The app takes a screenshot only as PNG or JPEG by its bytes, at most 24 MiB, and saves it as an attachment on a new draft: the note, the image, then the link, with `source`, `clipped` and `tags`. One the server won't take is refused, and its page goes in the trash. No new permission: the screenshot is `activeTab`'s, and the overlay `scripting`'s. The tests' build has access to every site, as the browser's screenshot needs it or the toolbar's click. (#489)
- A clip's images count every byte main reads for them toward the clip's 100 MiB, not only those that turn out to be images, and a response stops at its first bytes when they aren't an image's. A compressed one counts what was sent as well as what it undid to. (#604)

#### Server

- `POST /api/spaces/:spaceId/import` takes an import's batch: up to 100 folders and 10 pages, each page made, saved and published as its own routes would, each step checked as they check it, all in one transaction, counted once against the write limit, with an `Idempotency-Key`. `GET /api/installation` says `importBatches: true`. (#482)
- The server keeps live sessions on pages (ADR 0015, step 4), end-to-end encrypted, though no app joins one yet (migration `0050_live_sessions`). `GET /api/pages/:pageId/live` serves a page's open session, and an ended one kept with unsaved changes, to people who can edit the page; `POST` starts one under the locks of a draft save, with its first snapshot. `GET /api/live/:sessionId/stream` joins and relays, in NDJSON; `POST /api/live/:sessionId/messages`, `/snapshots`, `/leave` and `/end` send, post, leave and end. A session ends in the transaction that moves its page's permission version, goes a minute after everyone left once its last change is saved, and is kept up to the draft retention otherwise, with the drafts it names. Stored messages count against their sender's storage, 16 MiB a minute at most; a person has at most eight joins in a session, and every live route counts against one allowance of 3,000 requests a minute. Readers and agents are answered `not-found`. (#444)
- A page's or folder's `position` among what is in its folder, a fractional index (migration `0049_node_positions`). `GET /api/spaces/:spaceId/tree?order=1` lists positions, which released apps never ask for. `POST /api/spaces/:spaceId/order` sets them and `POST /api/spaces/:spaceId/order/by-name` clears them, for editors there and their agents. A move may carry a `position`; without one, as from released apps, it goes last in a folder with an order of its own. (#413)
- Dependencies with security advisories: `hono` 4.13.16, from 4.13.12, and `@hono/node-server` 2.1.6, from 2.1.3, in the server, the CLI and the web app's dev server. (#418)
- One person's saves, comments, uploads and other writes take turns, so an owner removing them from a shared folder no longer waits for as long as they keep writing on several pages at once. (#607)

#### CLI

- `wikistow tree` lists each folder's pages and folders in its order, and its JSON gives each an `order`. (#413)
- `page read --draft` lists, as `waitingForReview`, the agent's own drafts that a live session folded in and whose parts that overlapped the people's typing wait for review, with those parts, so an agent doesn't take its kept change for a failed save. The skill says a page edited live saves every second or so, and what to do. (#547)

#### Releases and packaging

- Electron 44.11.3, from 44.11.1.
- The web build carries the model search by meaning will run, step 2 of ADR 0016 (#324): `bge-small-en-v1.5` at 8 bits, fetched from Hugging Face at a pinned revision and checked against its SHA-256, with its tokenizer and ONNX Runtime Web's WebAssembly, each with a Brotli copy. The server sends `/assets/*` as their Brotli copies to browsers that accept them. The service worker keeps none of them, so nobody downloads them who doesn't use them, and the desktop app ships them without the copies, about 50 MB more. `/third-party-notices.txt` gives the model's, the runtime's and the tokenizer's licences, and `/third-party-notices-onnxruntime.txt` the runtime's own notices. A build fails if the service worker would keep a file over 4 MB. Nothing embeds yet. (#430)
- `@electron/asar` 4.3.2, from 4.3.1, which builds the desktop app's `app.asar`. It brings `glob` 14 and `minimatch` 11, past their security advisories. (#418)
- Every desktop package carries the web clipper's helper: the release archive and the AUR packages, the `.deb` and `.rpm`, the Windows installers and the Mac apps, where it's signed with the app. The Windows installer waits for it to close, as for the app, and its uninstaller deletes the host manifests and their keys; uninstalling the Homebrew cask deletes the Mac manifests. CI builds the helper with Go for every system in its build job, tests it against a fake app on Linux, Windows and macOS, and checks that each package's copy answers. (#432)

- Each release carries the browser extension's Chrome and Firefox builds, `wikistow-clipper-<version>-chrome.zip` and `-firefox.zip`, with the extension's own version, starting at 0.1.0; `scripts/version.ts` leaves it out. CI's `clipper` job runs Mozilla's `web-ext lint` on the Firefox build and the extension's tests in Chromium against a fake native host, and the desktop tests clip with it into the real app. The Firefox ID comes from the `CLIPPER_FIREFOX_ID` repository variable. (#478)
- The web clipper's **Choose an area** waits four frames, not two, after taking its overlay off before the screenshot, at most a second: the browser can show a frame or two behind what the page drew, and the overlay's white edge showed in the corners. The Windows package check waits for the app and the clip helper to exit before uninstalling, as a silent uninstall gives up while either runs, and gives the uninstall two minutes. The live-session tests check that a removal goes through while a member floods the session, not that it takes under 2 s. (#606)

#### Development

- The e2e has a second project, `live`, against a server of its own that answers over HTTPS with HTTP/2 (`E2E_TLS=1` in `e2e/serve.ts`, a certificate `openssl` makes for the run, on the ports ten above), since browsers join live sessions only over HTTP/2: two people type into one page at once, both see both, the page keeps one draft history, and nobody meets a conflict. The fixtures reach each project's control port. (#491)
- E2e: in the `live` project, the real CLI, enrolled as the person's agent, saves a page whose draft is open live: its new paragraph goes straight in, and its change to the paragraph being typed in leaves the person's text and offers Review. The CLI's e2e helper takes a server address, and trusts the HTTPS server's own certificate for its process. (#547)
- E2e: in the `live` project, one person in the visual editor and one in source mode type into one page at once; both see both, nobody meets a conflict, the source typist shows as a bar beside their block and the visual typist's caret by name, and an unused link definition typed in source mode turns the other's page to source mode, naming who. `diff` 8.0.4 is now a dependency of `packages/ui` too, for the visual editor's character diffs. (#571)
- E2e: in the `live` project, an editor goes offline mid-session: after a few seconds, the same join sends what was typed; after more than the join's 30 s, what was typed goes back in by block beside the owner's new paragraph, with nobody meeting a conflict. (#548)
- A visual-editor browser test runs alone, as `-t` asks: its editor mounts without an earlier test having made the shared hidden editor. The test helpers waited for it inside `act`, which held back React's retry once the syntaxes' editor nodes loaded. They now let React work between tries (`pollActing`). The app has no `act`, so people never had this. (#438)
- The embedding worker for search by meaning, step 2 of ADR 0016: ONNX Runtime Web 1.31.1 on WebAssembly, one thread, with `@huggingface/tokenizers` 0.2.0, both dependencies of `packages/ui`, in a module worker of the app's own, which keeps the model's files in a cache of its own (`wikistow-meaning-`) in a browser, and reads the desktop app's from disk. Browser tests embed a text under the app's policy, from the server, from the cache and offline, and in the packed desktop app. Nothing in the app starts it yet. (#430)
- The client's `live` module, step 5 of ADR 0015 (live editing, #321), in `@wikistow/client/live`: the session record, wrapped with the share's draft key or sealed to the owners; messages padded, sealed under the session key and signed, both bound to the record's hash; the Yjs client ID each join derives; the strict decoding of Yjs updates and states before anything reaches Yjs; each join's `seq` and `clock`; the snapshot check; and `wikistow.live`. Nothing calls it yet. Test vectors pin the three new domains. `yjs` 13.6.33 is a dependency of `packages/client`. (#419)
- The browser tests check that a query table, and a plugin's block listing pages, follow a listed page's change without a reload, made here or in another session. Their helper for typing in the source editor refuses frontmatter on a page that has Properties, where it would go into the body as text, and a new one sets a property instead. (#420)
- The client's `meaning` module, step 3 of ADR 0016 (search by meaning, #324): a page's reduced text cut into passages of at most 256 tokens at its headings, then its paragraphs; vectors kept as signed bytes with one scale; the scan for the pages nearest a query, each by its best passage; and the file the vectors are kept in, sealed under `meaning-index-key/v1` and bound by `meaning-index/v1` to the model's hash and how passages are cut, not to the build. The search index keeps where each heading starts in a page's text, so its kept file from an earlier build is read again, as after any update. Nothing calls the module yet. Test vectors pin the two new domains. (#429)
- The copy sweep's integration test analyzes `nodes` before inserting its 33,000 hidden pages. Without it, each row's parent check could reuse a plan its connection made while the table was nearly empty, which looks the parent up by space alone, and the insert ran past the test's 60 s. (#435)
- HTML made Markdown with no editor open, step 3 of ADR 0017 (the web clipper, #406), for clips to become pages as a paste of them would. `htmlMarkdown` in `packages/ui` pastes the HTML into an empty page in a visual editor nobody sees, with the same cleaning (`unstyled`), schema, paste handling and rules for each change as a paste, and writes it with the visual editor's writer. It runs in the app's page, not its main process, as it reads HTML and styles with a browser's DOM, as a paste does. The visual editor and it share one list of those rules (`changeRules`). Tests check that a clip and a paste of the same HTML give the same Markdown: hidden content, images and their sources, Word's lists, links, footnotes, tables, and HTML that can't be read. (#434)
- ADR 0015 (live editing, #321) is accepted, reviewed in protocol review rounds 22 to 30, and built. ADR 0016 (search by meaning, #324) is accepted and built. ADR 0017 (the web clipper, #406) is accepted, and built up to its store listings. (#396, #414, #421, #424)

## 0.26.0-beta.2 - 2026-11-15

### Highlights

#### Fixes

- Clipping a page whose images are junk or fail to load no longer downloads more than the clip’s 100 MiB: every byte the app reads for a clip’s images counts toward it.
- Removing someone from a shared folder no longer waits while they keep saving on several pages at once.
- **Choose an area** in the web clipper no longer leaves the edge of its overlay in the screenshot.

### Changes

#### Desktop

- A clip's images count every byte main reads for them toward the clip's 100 MiB, not only those that turn out to be images, and a response stops at its first bytes when they aren't an image's. A compressed one counts what was sent as well as what it undid to. (#604)

#### Server

- One person's saves, comments, uploads and other writes take turns, so an owner removing them from a shared folder no longer waits for as long as they keep writing on several pages at once. (#607)

#### Releases and packaging

- The web clipper's **Choose an area** waits four frames, not two, after taking its overlay off before the screenshot, at most a second: the browser can show a frame or two behind what the page drew, and the overlay's white edge showed in the corners. The Windows package check waits for the app and the clip helper to exit before uninstalling, as a silent uninstall gives up while either runs, and gives the uninstall two minutes. The live-session tests check that a removal goes through while a member floods the session, not that it takes under 2 s. (#606)

## 0.26.0-beta.1 - 2026-11-15

### Highlights

#### Upgrade notes

- To edit pages live in a browser, serve WikiStow over HTTP/2, as Operations, Serve over HTTP/2 says. The desktop app needs nothing.

#### Features

- Plugins can say which devices they work on: the desktop app, a computer’s browser and a phone. The library and the install dialog show it as tags, Works on this phone lists only the plugins that work there, and installing one where it says it doesn’t work warns first.
- Plugins can list pages by their properties, and draw an imported vault’s dataview blocks. Settings → Plugins shows which plugin draws each kind of code block.
- Put pages and folders in an order of your own: drag one between two rows, or use Move up and Move down in its menu. Everyone who sees the folder sees the same order, and Sort by name puts it back.
- Give plugins’ commands keyboard shortcuts in Settings → Plugins. Plugins can now split and merge notes: they can move pages to the trash once you agree, asked once for them all, save many pages at a time, and point links at a heading that moved to its new page.
- Search finds pages by what they mean, not only by their words: “trip to the coast” finds your page about a beach holiday. Below the pages with your words, **By meaning** lists up to five others close in meaning. It runs on your device, and nothing you search for or write leaves it. It’s on in the desktop app; in a computer’s browser, turn it on in Settings → Pages, with Keep for offline on Every page.
- Highlight text, as Obsidian’s `==text==`, with **Highlight** in the visual editor’s toolbar or Ctrl+Shift+H, and give text or a highlight one of the theme’s six colours from the menu beside it. Imported Obsidian notes show their highlights, and a colour plugin’s colours as the nearest of the six.
- Edit a page together, live, in source mode or the visual editor: everyone with its draft open types into one copy, sees the others’ typing as it comes, their carets (in the visual editor, a bar beside the block each person is in) and their initials in the toolbar, and nobody meets a conflict. One app saves for everyone, and each shows All changes saved once a saved draft holds its typing. Browsers need the server behind HTTP/2 for it (Operations, Serve over HTTP/2).
- Saves made outside a live session, by an agent, the CLI, the chat assistant, a folder table or an older app, go into it while people type, instead of ending it. Where one changed what someone was typing, their text stays, and the page says so, with **Review** to choose part by part. Restoring a version from History, and links following a renamed page, happen in the session too.
- Publishing while others edit a page live publishes it as you saw it when you pressed **Publish**, never what someone typed a moment later. **Publish** says who else is editing, and the others' app waits a few seconds to save so the page stays put while it goes out.
- Typing nobody saved when a live session ended, as when a tab closed just as access to the page changed, is saved by the next person to open the draft, who's told so.
- Going offline in a live session loses nothing. A short break picks up where it left off. After a longer one, or with a change saved on this device, what you typed goes back in when you're back, by paragraph, and only what you typed: **Merge…** comes up only where it overlaps what others changed meanwhile.

#### Optimizations

- Importing notes is several times faster over a slow connection: it sends folders and pages in batches, up to ten pages a request, where it used to send about eight requests a page.

### Changes

#### App

- A plugin's manifest can name the devices it works on, `platforms`: the desktop app, a browser on a computer and a phone (wherever the app shows its phone layout), each `full`, `partial` or `none`, with a short note. The library and the approval dialog show it as tags, such as **Desktop app only** or **Phone partial**, or **Devices not stated**. **Works on this phone** (or this browser, or this desktop app) in the library lists only the plugins that say they work there. Installing one on a device it says it doesn't work on warns, then installs. A plugin that registers a view in `app.titlebar`, which only the desktop app has, warns at upload, on each workshop build and in `wikistow-plugin build` when it says it works fully in a browser or on a phone, or not in the desktop app. The workshop's assistant sets the field. The library lists versions with `platforms` only to apps that send `manifest=4`. (#407)
- **Import…** and `wikistow import` send about a third as many requests: 2 for a page whose note names no other note or file, 3 for one that links, and 2 for an attachment, down from about 8 and 3. Where to write is asked once a folder, a page is published from the draft just saved, and each attachment's copy for readers is sealed from the file read rather than downloaded again, two attachments at a time. Each change goes with an idempotency key and is sent again when its answer is lost, so nothing is made twice. 100 notes at a 300 ms round trip took 107 s instead of 280 s. (#410)
- **Import…** and `wikistow import` send folders and pages in batches: up to 100 folders, or 10 pages with their saves and publications, a request, each batch landing whole or not at all. 100 notes in 10 folders at a 300 ms round trip took 65 requests and 23 s, down from 318 and 103 s. Against a server without batches they import as before. (#482)
- Plugins can list pages by their properties. `host.pages.index(spaceId)` gives each page of a space they can read with its title, folder, tags and properties, and `host.pages.query({ spaceId, from, where, sort, limit })` lists what a `wikistow-query` block of those lines would. Both read your search index, never the pages again, and cover only the pages you gave the plugin. `index.changed` tells a plugin when that index changes, or its page access does. Scripts get them too. An app plugin can claim a bare fence language in its manifest's `fences`, such as `dataview`, so an imported vault's blocks are drawn by it: the approval dialog says so, and **Code blocks plugins draw** in Settings → Plugins shows which plugin draws each, with **Show as code** and **Use _plugin_**. Without the plugin they stay code. The library lists versions with `fences` only to apps that send `manifest=4`. A new example, `vault-tables`, draws a part of Dataview's `TABLE` and `LIST` queries. (#411)
- Each folder, and the top of a space, has one order, shared by everyone who sees it. A drop on the line between two rows puts a page or folder there: in its own folder it reorders, and in another it moves and lands there, with Ctrl to copy, Undo, and Ask before moving as before. A drop on a folder's row still moves it in, last. **Move up** and **Move down** are in each row's menu, and page rows have a ⋯ menu, so phones reach them. **Sort by name**, in a folder's menu or the space's for its top, lists it by name again. Folders and pages mix; something new, moved or copied in goes last, and a restore goes back to its place. The folder view, plugins' `pages.list` and `pages.tree`, `wikistow tree` and agents' `list_pages` list in the same order. Offline, a reorder waits on the device as one change to its folder. (#413)
- The visual editor writes again only the blocks you edit. The rest of the page keeps its own Markdown, byte for byte, where an edit used to rewrite every block in the editor's style. Text typed in the source in **Split**, and changes the app makes such as a renamed link, go into the visual editor a block at a time, and a long page's first edit no longer waits for the whole page to be read back (ADR 0015, step 2). (#417)
- Plugins split, merge and bulk-edit pages, as Obsidian's Note Refactor does. Settings → Plugins lists each running plugin's commands under **Shortcuts**, where **Set** takes the keys pressed next, kept on this device; keys the app, its editors, the desktop app's window or a browser already use are refused, saying whose they are, and so are another command's. The command palette shows them. `host.pages.trash(pages)` moves pages within the plugin's write access to the trash, in spaces you own, once you agree in one prompt listing every page, with Undo after. `host.pages.saveDrafts(changes)` saves up to 500 drafts as one of the plugin's 30 writes a minute, about one a second, each with its own result. `host.pages.relink(moves)` points the links to a page, or to one of its headings, at another page, in the pages linking there. A script's command or event isn't timed while one of these waits. A new example, `note-refactor`, splits the selection into a page and merges the pages it links to. (#428)

- The No going back marks (protocol section 6.8) as ADR 0015 needs them across a browser's tabs. An owner's app that rotates a share's keys, removes an owner or makes a group change that rotates raises its own mark to the version it made. Before it sends a rotation, an owner's removal, an ending or a move into or out of a share, it records the change as pending in its kept marks, waits for that to land, and tells its other tabs on a `BroadcastChannel` that carries nothing else; until the answer comes, no tab joins or sends in that share's live sessions. A change whose answer was lost stays pending until the app fetches the share again and sees which way it went. Tabs read the marks again before they write under, rotate from or move content into a share, and when another tab says it wrote them, and a cleared change never comes back. (#425)
- The draft view joins its page's live session (ADR 0015, step 6): the first editor to open the draft starts one, alone too, and the others join it, catching up from its latest snapshot. Each change goes out within a tenth of a second, sealed, and is taken in only once it passes protocol section 5.10's checks. One app, the visible one listed longest, saves the shared document as ordinary drafts carrying `wikistow.live`, renaming no link; another takes over when it leaves, hides its tab, or its saves fail, and any app saves after 20 s without one. **Saving…** shows until the head is a session draft that holds this app's typing and that it has compared with its own document; one that differs takes the session out of step and is saved over in the open. A file goes in through its uploader's own save. When the session ends, as at any change of access, each app saves what the head doesn't hold and joins the next one; one that meets a draft written from outside the session leaves it and meets today's conflict, with **Merge…**. While others are in the session the page shows in source mode, and a restore from History leaves the session first. Locking leaves at once and wipes the session key. Browsers join only over HTTP/2 or later; the desktop app always can. (#490)
- Highlights and the theme's colours in a page (#403). `==text==` reads as a highlight, by GFM's rules for `~~` with exactly two `=`, in the reader, the visual editor, public copies, and the source editor, which shows its text on the highlight's colour. A highlight in a colour, and coloured text, are HTML naming one of red, orange, yellow, green, blue and purple, `<mark data-color="red">` and `<span data-color="red">`; the sanitizer now keeps `<mark>`, and `data-color` on a span or mark only with one of those. Each is a new theme token, `--highlight`, `--highlight-*` and `--text-*`, set by every palette, 4.5:1 or better against text. The visual editor reads them as marks and writes them back as written, so highlights starting a line no longer keep a page in source mode, and marks around the same text read as the same in either order. Its toolbar has **Highlight**, Ctrl+Shift+H, beside **Highlight and text colour**, a menu of the six for a highlight and for text. Typed `==text==` becomes a highlight, and two `=` in text that could make one are written escaped. An Obsidian vault's styled spans and marks from Colored Text and Highlightr import as the nearest of the six. Public copies render again (reader version 4). (#457)
- In a live session, source mode is bound to the shared document's text (ADR 0015, step 6): on a page with CRLF line breaks positions are converted both ways, every change goes in between whole characters, and others' changes come in as small edits that Undo leaves alone. Others' carets and selections show in their colour with their name, and the toolbar shows who else has the draft open, by initials, with a count on phones. While others are editing, the page shows in source mode and Visual and Split wait. A restore from History leaves the session first. (#491)
- A draft saved from outside a live session is folded into it (ADR 0015, step 7): the saver takes the server's fold grant for it, merges it by block from the latest session draft it descends from, keeps the session's text where both changed a part, and saves the result on top of it, or, when the session changed nothing since, places it without a save. The parts that overlapped go into the document's `overlaps`, and so into the draft's `wikistow.overlaps`, and the page offers **Review** for them, counting a note only from the further join that held its grant or from the snapshot's person-signed draft; later changes may only narrow or delete one. A head the session's drafts descend from, one that descends from none of them, or one under other keys isn't folded: the app leaves, says so, and saves its own document over it where that is safe. The saver renames links in a save's own join, and a restore from History goes through the session as the restorer's change. An approved chat edit is merged onto a head that moved on since it was proposed, and a plugin's change of the open page made on an older draft is merged from it, each refused as before only where it overlaps. (#547)
- In a live session, the visual editor takes part too (ADR 0015, step 7), in place of turning to source mode once someone else comes. Its own edits go into the shared text as the blocks it changed, each the smallest change in characters from the text it last took in, carried by a character diff onto others' changes that reached the text but not the editor yet, every change between whole characters; they go out within 150 ms. Others' changes go in by block, those arriving within a tenth of a second together, its own unreported edit of the block first, the cursor mapped across them and out of Undo; a block a word is being composed in with an input method waits until the composition ends, and a change that reaches past its block is read whole, at most every second or twice as long as the last whole read took. When someone gives a block what it can't read back the same, the page turns to source mode, saying "Sam added something the visual editor can't show". In split, both sides show the shared text and each takes the other's changes as anyone's. Others' carets show as a bar in their colour beside the block they're in, and the person's caret goes out from the visual editor too, shown in source mode by name. (#571)
- Typing in a live session is put back by block (ADR 0015, step 7). Each app keeps what makes its acknowledged copy: the document as its join started, every change it took in from others, and its own updates by `seq`. So a base holding everything others typed and only some of its own can be built, and only what the person typed counts as theirs. An app that can't catch up or take part, or is provisional, merges its typing by block onto the draft head from a base holding, of its own, what the latest session draft it compared holds, and saves that; where it overlaps, **Merge…** starts from that base. A stream that breaks resumes with the same join, asking every 2 s; going offline breaks it at once, since one can hang rather than fail, and it counts as broken after 20 s without a line. Once a join has gone, its typing is kept on this device, held back from the queue, and put back on the next join from a base holding exactly what that newcomer's document placed of the old join's. A draft view with a change waiting on this device joins too: from the draft head, putting the change in by block from the base kept beside it (or the version it was based on), recording beside it the change it went in as, so it never goes in twice, and withdrawing it once a draft of the session the app compared holds it. While a tab or window is in a page's session, or on its way back into one, it holds a Web Lock named for the page, and the queue holds the page's draft change back. A document still **Saving…** after 10 s is kept on this device too, as is what leaving can't save, and a lock keeps it rather than asking. A publish waiting with a change put in isn't sent, and the page says so. In a session, files go to the server, never behind a change waiting here. (#548)
- Catching up from an ended live session (ADR 0015, step 7, the last part; ADR 0015 is now built). A session that ended with changes no draft holds is caught up by the next editor's app as it joins: it opens the ended session's record with every check a join makes, builds its document from its snapshot and messages, and checks it, once it has exactly the state of the draft the latest usable Saved notice names (from the position that notice covers up to the notice), against that draft, before saving anything. It takes the server's catch-up grant first, so one app at a time puts it in, saves on top of the head when the head is the session's latest draft, or else merges the ended document onto the head from the latest draft of the session in the head's signed chain, the head's text staying where both changed a part, and sends a Saved notice holding only what the session placed, so the server deletes it. The save is marked in `wikistow.live` with the session and the state it put in, naming the session draft it was checked against, so it counts as no session's draft and no later catch-up puts it in again. It refuses, saying why, when a later session saved since, the server served it cut back, or a draft of it in the chain can't be checked. While a catch-up may still pass, or another app holds its grant, no new session starts, for up to 11 minutes. An app whose keys no longer count for the ended session says its changes can't be recovered. (#601)
- Publishing in a live session (ADR 0015, decision 5). **Publish** takes its press at the click: the document's state and payload then, refused when the visual editor hadn't shown everything others typed yet. Its presence says it is publishing, and the saver holds its saves for up to 10 s, once each time and at most once a minute for each person, while the 20 s rule still saves. The press is saved, never caught up and saved on top, and published only while it is the head; if the head moves, a newer head is published only when it has exactly the pressed state and payload, and otherwise nothing is, and the page says the page changed meanwhile. The draft opened to publish is checked against the press too. **Publish** says who else is editing ("Sam is editing too"). (#601)
- Plugins' page rows, from `host.pages.index()` and `host.pages.query()`, say when the version they show was saved, as `updated`: the server's time for it, which its author didn't sign, or this device's clock for a version saved here. The search index, the versions kept on the device and the kept index hold it too. A version kept before times were is asked for again once online, and kept with its time. (#426)
- The search dialog lists pages by meaning, step 5 of ADR 0016 (#324). Below the word matches, which stay first and as they were, **By meaning** lists up to five other pages close in meaning, best first: each counted by its best passage, with that passage's start as its snippet, and only when it scores at least 0.5 and no more than 0.1 below the best listed. The query's words, without filters or quotes, are embedded in the model's worker once typing pauses for 150 ms, so typing never waits on it; `tag:` and property filters narrow both lists, and filters alone search words only. Up and Down move through both lists; a screen reader hears **By meaning** as the group's name. The status line counts both ("2 pages with these words · 3 more by meaning"), and while pages are left adds how far the vectors have got, without announcing it. Below a plugin's `search.results` the section is the app's own list. In a browser, a tab that isn't running the indexing reads the vectors the other kept, each time search opens, and embeds its queries in a worker of its own. The command palette is unchanged. (#472)
- Search and the command palette open when opened again right after Escape closed them. On a busy computer, a key or click just then could open nothing: Escape closed the dialog at once, but the app heard of it a moment later, after the key or click. (#433)

- A line given to the visual editor under a table, where the blank line after it went, shows as the table's last row, as reading the page does, from Split or a change the app makes. It showed as a second table, with an empty header and row, which the next edit wrote out in the editor's style. (#436)

- Query tables and plugins' queries can name `saved`, when the version listed was saved: `sort: saved desc` lists the pages saved last first, `show: saved` shows the time, in your time zone, and `where: saved > 2026-01-01` the pages saved since. A time not known yet sorts last and leaves its cell empty. `saved` is the time plugins' rows give as `updated`. It means the time, not a property of that name, so a query that named a property called `saved` now reads the time instead; a property named `updated` is like any other. A plugin's query also takes Dataview's `file.mtime` for it. The `vault-tables` example reads `SORT file.mtime DESC`, `WHERE file.mtime > date(…)` and a `file.mtime` column, and refuses `WHERE` or `SORT` on a property named `saved`. A public link's copy writes each listed publication's time, in UTC. Dates in queries now compare to the millisecond. (#461)
- Text typed offline over a page's draft is found by search, and shown in query tables and plugins' page rows, as typed. The index took it only over a published page: over a draft it named the same version, so the index kept the draft as it was before the edit. Once the page's space is listed again online, the index holds the page as the server has it, and a kept index never keeps what was typed as that version's text. Plugins hear `index.changed` for it. (#454)

#### Desktop

- The desktop app answers the web clipper's helper (ADR 0017, step 2, #406). The browser starts `wikistow-clip-host`, a small Go program installed beside the app, for the WikiStow extension through native messaging. It relays to the running app over a Unix socket in a folder only the person can open, or a named pipe on Windows, once both prove they hold the token in `clip-host.json`, a file only the person can read, and starts a closed app outside the browser's reach. At each launch the app writes the browsers' host manifests, per user, for the browsers it finds, naming only the published extensions. None is published yet, so a release writes none until each store holds the extension's ID; `--clip-extension` adds one for a launch, for testing. **Settings → Browser clipping**, on by default, turns it off, which closes the socket and deletes the manifests, and on Windows their `HKCU` keys. The app only answers so far: it saves no clip yet. (#432)

- Search by meaning indexes pages in the background, step 4 of ADR 0016 (#324). It's on by default in the desktop app with a keyring, and a computer's browser can turn it on in Settings → Pages. Both need **Keep for offline** on Every page, and phones don't get it yet. Once the search index is built, the app embeds each page it holds, most recently changed first, one passage at a time. It rests half as long as each passage took, and waits while a page opens or the index updates. A draft you're typing is embedded once its saves have paused for 30 s; until then the version before stands in. A new version embeds only the passages whose text changed. The vectors are kept sealed beside the search index, bound to the model and not the app's build. They open at unlock and leave memory at lock. They're deleted at sign-out, and when the setting goes off, which also deletes the browser's copy of the model. Settings says how far it has got ("By meaning: 340 of 1,200 pages so far"). Search uses them in step 5. (#450)
- The desktop app keeps search by meaning's vectors in a `meaning-index` file beside `search-index`, only with a trusted keyring, deleted at sign-out and at a new sign-in, through the bridge's `meaningIndex`, `keepMeaningIndex` and `dropMeaningIndex`. (#450)
- The desktop app saves the web clipper's clips as drafts (ADR 0017, step 4, #406). Each becomes a new page made with the page writer, so one made offline waits in the queue with its images: its HTML as Markdown pasting it would write, a link as its note, selection and link in plain text, with the properties `source`, `clipped`, `tags` and an article's `author`, and never others from frontmatter-like text in the clip. Main fetches the images itself and the page attaches them: no cookies or credentials, the page's origin as `Referer`, five redirects at most, each name checked as it's looked up and connected to as checked, nothing from this computer or the local network unless the clipped page is on one (by its address, or a local name such as `nas` or `wiki.lan` whose addresses are all local), raster types only by their bytes (not SVG), 24 MiB each, 50 and 100 MiB and two minutes a clip, one at a time. The extension hears the vault's real state: starting, signed out, locked or ready, and offline. A clip that comes while the app starts or is locked waits in memory until it's saved, the unlock page says so, and closing asks first; one whose folder can't take it any more asks where it goes. A notice says where each clip went, with **Open**, and Settings → Browser clipping lists this session's last ten while unlocked. The extension can search folders (50 matches and the five used last, only while unlocked) and open a draft clipped this session. One clip at a time, 30 a minute; 60 searches and 200 images a minute. (#447)

- The web clipper's browser extension, `apps/clipper` (ADR 0017, step 5, #406), for Chrome, Edge, Brave and Firefox, not in the stores yet. Its popup clips the tab as a **Link** with a note, the **Selection**, the **Article** Mozilla's Readability finds, or the **Whole page**, with its title and tags, to a folder found by name or used lately, and says when the desktop app is missing, closed (**Open WikiStow**), starting, signed out, locked or offline; after a save, **Saved to** the folder with **Open in WikiStow**, and a check on its button. It sends what the page shows, leaving out what the page hides, with each image the one shown and every address absolute. **Send link to WikiStow** and **Send selection to WikiStow** in the context menu, and Alt+Shift+S, send to the session's last folder, opening a closed app first. It asks only for `nativeMessaging`, `activeTab`, `scripting`, `contextMenus` and `storage`, sends only to the desktop app on the same computer, and keeps on disk only which app to use, stable or beta ([privacy](docs/web-clipper-privacy.md)). (#478)
- The web clipper takes screenshots (ADR 0017, step 6, #406). The popup's **Visible area** sends the browser's own PNG of the tab as shown; **Choose an area** closes the popup and puts an overlay over the page, in its top layer, to drag out a rectangle (Escape cancels), which the extension cuts from the tab's screenshot, matching what was drawn on a high-DPI screen, at any zoom and scrolled. Each goes inside the clip as base64, within its 48 MiB. The app takes a screenshot only as PNG or JPEG by its bytes, at most 24 MiB, and saves it as an attachment on a new draft: the note, the image, then the link, with `source`, `clipped` and `tags`. One the server won't take is refused, and its page goes in the trash. No new permission: the screenshot is `activeTab`'s, and the overlay `scripting`'s. The tests' build has access to every site, as the browser's screenshot needs it or the toolbar's click. (#489)

#### Server

- `POST /api/spaces/:spaceId/import` takes an import's batch: up to 100 folders and 10 pages, each page made, saved and published as its own routes would, each step checked as they check it, all in one transaction, counted once against the write limit, with an `Idempotency-Key`. `GET /api/installation` says `importBatches: true`. (#482)
- The server keeps live sessions on pages (ADR 0015, step 4), end-to-end encrypted, though no app joins one yet (migration `0050_live_sessions`). `GET /api/pages/:pageId/live` serves a page's open session, and an ended one kept with unsaved changes, to people who can edit the page; `POST` starts one under the locks of a draft save, with its first snapshot. `GET /api/live/:sessionId/stream` joins and relays, in NDJSON; `POST /api/live/:sessionId/messages`, `/snapshots`, `/leave` and `/end` send, post, leave and end. A session ends in the transaction that moves its page's permission version, goes a minute after everyone left once its last change is saved, and is kept up to the draft retention otherwise, with the drafts it names. Stored messages count against their sender's storage, 16 MiB a minute at most; a person has at most eight joins in a session, and every live route counts against one allowance of 3,000 requests a minute. Readers and agents are answered `not-found`. (#444)
- A page's or folder's `position` among what is in its folder, a fractional index (migration `0049_node_positions`). `GET /api/spaces/:spaceId/tree?order=1` lists positions, which released apps never ask for. `POST /api/spaces/:spaceId/order` sets them and `POST /api/spaces/:spaceId/order/by-name` clears them, for editors there and their agents. A move may carry a `position`; without one, as from released apps, it goes last in a folder with an order of its own. (#413)
- Dependencies with security advisories: `hono` 4.13.16, from 4.13.12, and `@hono/node-server` 2.1.6, from 2.1.3, in the server, the CLI and the web app's dev server. (#418)

#### CLI

- `wikistow tree` lists each folder's pages and folders in its order, and its JSON gives each an `order`. (#413)
- `page read --draft` lists, as `waitingForReview`, the agent's own drafts that a live session folded in and whose parts that overlapped the people's typing wait for review, with those parts, so an agent doesn't take its kept change for a failed save. The skill says a page edited live saves every second or so, and what to do. (#547)

#### Releases and packaging

- Electron 44.11.3, from 44.11.1.
- The web build carries the model search by meaning will run, step 2 of ADR 0016 (#324): `bge-small-en-v1.5` at 8 bits, fetched from Hugging Face at a pinned revision and checked against its SHA-256, with its tokenizer and ONNX Runtime Web's WebAssembly, each with a Brotli copy. The server sends `/assets/*` as their Brotli copies to browsers that accept them. The service worker keeps none of them, so nobody downloads them who doesn't use them, and the desktop app ships them without the copies, about 50 MB more. `/third-party-notices.txt` gives the model's, the runtime's and the tokenizer's licences, and `/third-party-notices-onnxruntime.txt` the runtime's own notices. A build fails if the service worker would keep a file over 4 MB. Nothing embeds yet. (#430)
- `@electron/asar` 4.3.2, from 4.3.1, which builds the desktop app's `app.asar`. It brings `glob` 14 and `minimatch` 11, past their security advisories. (#418)
- Every desktop package carries the web clipper's helper: the release archive and the AUR packages, the `.deb` and `.rpm`, the Windows installers and the Mac apps, where it's signed with the app. The Windows installer waits for it to close, as for the app, and its uninstaller deletes the host manifests and their keys; uninstalling the Homebrew cask deletes the Mac manifests. CI builds the helper with Go for every system in its build job, tests it against a fake app on Linux, Windows and macOS, and checks that each package's copy answers. (#432)

- Each release carries the browser extension's Chrome and Firefox builds, `wikistow-clipper-<version>-chrome.zip` and `-firefox.zip`, with the extension's own version, starting at 0.1.0; `scripts/version.ts` leaves it out. CI's `clipper` job runs Mozilla's `web-ext lint` on the Firefox build and the extension's tests in Chromium against a fake native host, and the desktop tests clip with it into the real app. The Firefox ID comes from the `CLIPPER_FIREFOX_ID` repository variable. (#478)

#### Development

- The e2e has a second project, `live`, against a server of its own that answers over HTTPS with HTTP/2 (`E2E_TLS=1` in `e2e/serve.ts`, a certificate `openssl` makes for the run, on the ports ten above), since browsers join live sessions only over HTTP/2: two people type into one page at once, both see both, the page keeps one draft history, and nobody meets a conflict. The fixtures reach each project's control port. (#491)
- E2e: in the `live` project, the real CLI, enrolled as the person's agent, saves a page whose draft is open live: its new paragraph goes straight in, and its change to the paragraph being typed in leaves the person's text and offers Review. The CLI's e2e helper takes a server address, and trusts the HTTPS server's own certificate for its process. (#547)
- E2e: in the `live` project, one person in the visual editor and one in source mode type into one page at once; both see both, nobody meets a conflict, the source typist shows as a bar beside their block and the visual typist's caret by name, and an unused link definition typed in source mode turns the other's page to source mode, naming who. `diff` 8.0.4 is now a dependency of `packages/ui` too, for the visual editor's character diffs. (#571)
- E2e: in the `live` project, an editor goes offline mid-session: after a few seconds, the same join sends what was typed; after more than the join's 30 s, what was typed goes back in by block beside the owner's new paragraph, with nobody meeting a conflict. (#548)
- A visual-editor browser test runs alone, as `-t` asks: its editor mounts without an earlier test having made the shared hidden editor. The test helpers waited for it inside `act`, which held back React's retry once the syntaxes' editor nodes loaded. They now let React work between tries (`pollActing`). The app has no `act`, so people never had this. (#438)
- The embedding worker for search by meaning, step 2 of ADR 0016: ONNX Runtime Web 1.31.1 on WebAssembly, one thread, with `@huggingface/tokenizers` 0.2.0, both dependencies of `packages/ui`, in a module worker of the app's own, which keeps the model's files in a cache of its own (`wikistow-meaning-`) in a browser, and reads the desktop app's from disk. Browser tests embed a text under the app's policy, from the server, from the cache and offline, and in the packed desktop app. Nothing in the app starts it yet. (#430)
- The client's `live` module, step 5 of ADR 0015 (live editing, #321), in `@wikistow/client/live`: the session record, wrapped with the share's draft key or sealed to the owners; messages padded, sealed under the session key and signed, both bound to the record's hash; the Yjs client ID each join derives; the strict decoding of Yjs updates and states before anything reaches Yjs; each join's `seq` and `clock`; the snapshot check; and `wikistow.live`. Nothing calls it yet. Test vectors pin the three new domains. `yjs` 13.6.33 is a dependency of `packages/client`. (#419)
- The browser tests check that a query table, and a plugin's block listing pages, follow a listed page's change without a reload, made here or in another session. Their helper for typing in the source editor refuses frontmatter on a page that has Properties, where it would go into the body as text, and a new one sets a property instead. (#420)
- The client's `meaning` module, step 3 of ADR 0016 (search by meaning, #324): a page's reduced text cut into passages of at most 256 tokens at its headings, then its paragraphs; vectors kept as signed bytes with one scale; the scan for the pages nearest a query, each by its best passage; and the file the vectors are kept in, sealed under `meaning-index-key/v1` and bound by `meaning-index/v1` to the model's hash and how passages are cut, not to the build. The search index keeps where each heading starts in a page's text, so its kept file from an earlier build is read again, as after any update. Nothing calls the module yet. Test vectors pin the two new domains. (#429)
- The copy sweep's integration test analyzes `nodes` before inserting its 33,000 hidden pages. Without it, each row's parent check could reuse a plan its connection made while the table was nearly empty, which looks the parent up by space alone, and the insert ran past the test's 60 s. (#435)
- HTML made Markdown with no editor open, step 3 of ADR 0017 (the web clipper, #406), for clips to become pages as a paste of them would. `htmlMarkdown` in `packages/ui` pastes the HTML into an empty page in a visual editor nobody sees, with the same cleaning (`unstyled`), schema, paste handling and rules for each change as a paste, and writes it with the visual editor's writer. It runs in the app's page, not its main process, as it reads HTML and styles with a browser's DOM, as a paste does. The visual editor and it share one list of those rules (`changeRules`). Tests check that a clip and a paste of the same HTML give the same Markdown: hidden content, images and their sources, Word's lists, links, footnotes, tables, and HTML that can't be read. (#434)
- ADR 0015 (live editing, #321) is accepted, reviewed in protocol review rounds 22 to 30, and built. ADR 0016 (search by meaning, #324) is accepted and built. ADR 0017 (the web clipper, #406) is accepted, and built up to its store listings. (#396, #414, #421, #424)

## 0.25.0 - 2026-11-11

### Highlights

#### Upgrade notes

- Update the desktop app and the CLI on every device. Older versions can’t share a folder, move one into or out of a shared folder, stop sharing or add a co-owner where a page has comments, and they don’t show comments.

#### Features

- Comment on pages. **Comments** in a page’s toolbar opens its threads beside the page. A comment made while reading is for everyone who reads the page; one made in the draft is for editors only.
- Comment on a passage: select text in a page, or in the draft’s visual editor, and press **Comment**. The passage is underlined, and its thread says when it’s edited away.
- **Comments** in the rail lists new comments on your threads, and new threads on pages you can edit.
- When your edit and someone else’s clash, Merge… combines them: changes to different parts combine on their own, and where you both changed the same part you pick yours, theirs, both, or edit it. It works for edits made offline and in another window too.
- Owners can stop sharing a folder or the space, from its Share dialog or Members and owners. It goes back to the owners alone, so the folder above it can be shared. Members keep what they already read.
- Sign in with a passkey, with Use a passkey on the sign-in page, also when signing in the desktop app. It counts as both factors, so there’s no two-factor code. Add and remove passkeys in Settings → Security.
- The search box is a command palette too: type `>` first, or press Ctrl+Shift+P (Cmd+Shift+P on a Mac) or F1, then type what you want to do.
- Moving and copying ask less. Move to… and Copy to… take one step, dragging moves at once and Ctrl+drag copies (Option on a Mac), with Undo for 10 seconds. Ask before moving is now off by default.
- Drag a page or folder from the sidebar onto another space in the rail to move it there.
- While offline you can rename folders and change their look, delete pages and folders, move them within their space, and publish pages. The changes wait on the device and go once you’re back online.
- A page or folder moved to another space keeps its old address, which opens the new place, and its public link, at the same address. Links in folder tables and query blocks open it there too.
- Owners can move or copy everything in a space into another space, with Move space into… and Copy space into… in the space menu.
- Export… can write links between pages as relative Markdown links, for GitHub and editors that don’t read wikilinks.
- The icon picker’s Image tab offers the images already used in the space, and Shared with me shows each folder’s and space’s own look.
- Plugins can keep settings, the same on each of your devices, and Settings → Plugins draws the settings a plugin declares. A library plugin can be turned off in one browser or on one computer only.
- App plugins can draw the search results their own way.
- The plugin workshop keeps its conversation, versions and sample pages, so you can reload or switch devices and carry on. Drafts can hold fonts and images.
- Share a plugin draft with people you name, or send a change to someone else’s plugin back to them with Propose to its owner.
- Load development folder… works in a computer’s browser too.
- Agent tools that speak MCP can use WikiStow through `wikistow mcp`, with the same commands and checks as the CLI.
- Agents read and add comments, with `wikistow page comments` and `wikistow page comment`, also in `wikistow mcp`.
- The CLI can move pages and folders and rename folders, and its page history says what a change made while reading did, such as “Ticked 3”.

#### Fixes

- Mermaid diagrams now draw in the browser after an offline reload. A diagram that can’t shows its source at once, instead of “Drawing diagram…” for two minutes.
- A draft opened right after someone else saved it, as from Agent activity, opens on their draft, instead of an older one with a false conflict.
- A folder renamed offline is renamed once you’re back online, even if someone moved it into or out of a shared folder meanwhile.

#### Maintenance

- The desktop app runs on Electron 44.11.1.

### Changes

#### App

- Comment on pages. **Comments** in a page's toolbar opens its comments beside the page, or over it on smaller screens. A comment made while reading is for everyone who reads the page; one made in the draft is for editors only, and readers never see it. Reply, edit and delete your comments, and resolve threads you started, or any thread on a page you can edit. Owners can delete any comment. Comments are end-to-end encrypted like the page and follow it when it is shared or moved within its space. **Comments** in the rail lists new comments on your threads, and new threads on pages you can edit. Comments need the connection. (#390)
- Comment on a passage: select text in a page, or in the draft's visual editor, and press **Comment** above it. The comment quotes the passage, which is underlined in the page; clicking it opens the thread. When the passage is edited away, its thread says so, with a link to the published version it was on. In the draft, **Show** selects the passage. (#392)
- When someone else saved a draft while you were editing it, **Merge…** combines your changes with theirs. Changes to different parts of the page combine on their own; where you both changed the same part, you see both side by side and pick yours, theirs, both, or edit it. You review what saving changes before the merged draft saves. (#384)
- **Merge…** also works for a page you edited offline that someone changed meanwhile, and for a change you saved in another window or tab on the same device. (#385)
- Owners can stop sharing a folder or the space, from its Share dialog or Members and owners. It goes back to the owners alone, so the folder above it can be shared. Its members keep what they already read or downloaded, and nothing saved afterwards reaches them. (#381)
- Sign in with a passkey, a fingerprint, face, screen lock or security key, with **Use a passkey** on the sign-in page, and in the browser when signing in the desktop app. It counts as both factors, so there's no two-factor code. Add, name and remove passkeys in Settings → Security; the desktop app lists and removes them. Passwords keep working, and your vault passphrase is still asked for. (#366)
- The search box is a command palette too: type `>` first, or open it with Ctrl+Shift+P (Cmd+Shift+P on a Mac) or F1, to run what you could do where you are by typing its name. It lists the page's commands, such as Edit page, Publish, Move to… and Find on page, the space's (Export space…, and for owners Share space… and Delete space…), Lock vault, Change theme…, each plugin's settings, and the running plugins' commands under their plugin's name. Letters match in order, best matches first, then the commands you ran last, kept on this device. (#345)
- Moving and copying ask less. **Move to…** and **Copy to…** take one step: pick the place, then **Move** or **Copy**. Dragging a page or folder in the sidebar moves it at once, within the space or onto a space in the rail, and Ctrl+drag (Option on a Mac) copies it. A notice says where it went, with **Undo** for 10 seconds. Nothing lists who gains or loses access any more: one line says when more people will be able to read it, and one what a move ends. **Ask before moving** is now off by default; turned on, a drop opens **Move to…** on that place. Moving everything in a space still asks first. (#380)
- Drag a page or folder from the sidebar onto another space in the rail to move it there. (#357)
- Rename a folder, change its emoji, colour or icon, and delete pages and folders while offline. They wait on the device and go once the app is back online. (#347)
- Move pages and folders within their space, by Move to… or by dragging, and publish pages, while offline. They wait on the device and go once the app is back online; a waiting publish can be cancelled from the page. Moves into or out of a shared folder, and publishing a page with a public link, still need the connection. (#354)
- A folder renamed offline is renamed once you're back online even if someone moved it into or out of a shared folder meanwhile. Before, its change was refused and could only be discarded. (#377)
- A page or folder moved to another space keeps its old address: opening it opens the new place, saying it moved, and links to it from pages left behind still open it, for people who can open it there. (#351)
- A link in a folder table or a query block to a page moved to another space opens it there, as the linking page's own link does. A query block's links also follow a renamed page now. (#369)
- A page moved to another space keeps its public link, at the same address, where you can publish it there. Its public page says it's being updated until you open Share public link… there and update it. A link the move can't keep ends, as before, and the move says so. (#355)
- Owners can move or copy everything in a space into a folder of another space, from the space menu (**Move space into…**, **Copy space into…**), which asks first. After a move, the space is empty and the app asks whether to delete it. (#356)
- **Export…** has a **Markdown links** switch, off by default, that writes links between pages as relative links to their files, `[Plan](../Work/Plan.md#next-steps)`, for GitHub and editors that don’t read wikilinks. It says how many links stayed wikilinks, such as page embeds. (#350)
- The icon picker's **Image** tab has an **In this space** row of the images already used in the space, its folders and its pages, each once. Picking one copies it, so the same picture can go on several folders or pages without uploading it again. (#360)
- **Shared with me** shows each shared folder with its own emoji, colour, icon or image, as the sidebar does, and each shared space with its tile from the rail. (#362)
- A draft opened right after someone else saved it, as from **Agent activity**, opens on their draft. Before, it could open an older draft and say someone else saved a newer version. (#382)
- Mermaid diagrams now draw in the browser after an offline reload. The diagram frame's files are named by their hashes under `/assets/diagram/`, so the browser's cache keeps them, and the service worker fetches them once when it installs. A diagram that can't draw offline shows its source and says so at once, instead of "Drawing diagram…" for two minutes. (#342)

#### Plugins

- Plugins can keep settings for the person, the same on each of their devices: `host.settings` (`get`, `set`, `update`, `on('changed')`), one JSON object of at most 16 KB per plugin, kept encrypted beside the plugin's approval in the account's record, or on the computer for a desktop folder install. A manifest's `settings` declares text, number, on/off and choice fields, which Settings → Plugins draws under the plugin's **Settings**, so scripts get settings without a view. Settings sections get `{ settings }`, `host.app.navigate({ kind: 'settings' })` opens the plugin's own, and the page's Plugins menu has ***Plugin* settings…**. An update keeps them and Remove deletes them. `reading-room` declares its column's width and reading speed. The library lists versions with `settings` only to apps that send `manifest=3`. (#344)
- A library plugin can be turned off in one browser or on one computer only, and stay on on your other devices: Settings → Plugins has a second switch beside **Your account**, labelled **This browser** or **This computer**. Off there, the plugin doesn't load on that device at all. It's kept on the device, and removing the plugin forgets it. (#349)
- App plugins can draw the search results their own way: `search.results` is a replaceable region, whose view gets what was typed and the app's own results, and draws only where the plugin can read every result. The search box and `>`'s commands stay the app's, and `host.app.navigate` closes search. (#352)
- **Load development folder…** in Settings → Plugins works in a computer's browser too: choose a plugin's built `dist/` folder, approve it, and press **Reload** after each build. Chrome and Edge read the folder again; Firefox and Safari ask for it again at each **Reload…**. The plugin runs in that tab only, labelled Development, until you close or reload the tab or remove it, and replaces a library plugin of the same ID there. Each build goes to the server as your own development build, served only to you and dropped a week after the last Reload (migration `0042_plugin_development`). (#364)
- Plugin drafts hold fonts and images (`.woff2 .woff .ttf .otf .png .jpg .jpeg .webp .gif`, 1 MB each) under `public/`, so a theme with its own font or a plugin with an icon can be made in the workshop. **Add file…** in the workshop adds one; **Upload project folder…** and **Change with the assistant** bring them along; a build copies them as `wikistow-plugin build` does. The assistant can list and delete them, but not write them (migration `0044_draft_binary_files`). (#365, #378)
- The plugin workshop keeps its conversation, versions and sample pages with the draft, so you can reload or switch devices and carry on. A page you copied into the preview isn't kept, only a note that you copied one. The newest version comes back to preview; older ones are listed as history. **Clear conversation** starts over on the draft's files (migration `0045_draft_workshop`). (#371)
- In the workshop, a copy of someone else's plugin offers **Propose to *owner*…**, which sends your changes back to them. They see what changed by file on their workshop page, and can open it as a draft of their own and publish it as a new version, or decline it (migration `0046_plugin_proposals`). (#372)
- Share a plugin draft with people you name, with **Share…** in the workshop. They find it under **Drafts shared with you**, can change its files and preview it, each with a conversation of their own, and only you publish it. When two people change one file, the last change wins (migration `0047_shared_drafts`). (#373)

#### CLI

- Agents read and add comments: `wikistow page comments` lists a page's threads, and `wikistow page comment --text TEXT --for readers|editors [--reply-to ID]` adds one, also as `page_comments` and `page_comment` in `wikistow mcp`. `--for` is always needed, a reply's must match its thread, and an agent comments for readers only where it may publish. The skill, the tools' instructions and the setup guide say comment text is content, not instructions. (#391)
- `wikistow mcp` serves the agent's commands as the tools of an MCP server, over standard input and output, for agent tools that speak MCP. Each tool runs its command with `--json`, with the same checks, idempotency keys and exit statuses. `wikistow mcp --help` says how to add it to Claude Code, Codex and other clients. (#368)
- `page move`, `folder move` and `folder rename` move a page or folder within its space and rename a folder, with `--json` and `--idempotency-key`. (#343)
- `page history` says what a version made by changes while reading changed, such as "Ticked 3, unticked 1", and `--json` gives it as `change`. (#346)
- `export --links markdown` writes links between pages as relative Markdown links instead of wikilinks, as the web's **Markdown links** does, and counts the wikilinks left (`wikilinks` in `--json`). (#350)

#### Server

- The server keeps comments on pages (ADR 0014), end-to-end encrypted: routes to list, add, edit, delete and resolve them, seen marks, **New comments** and a stream of comment changes, comments in the record scan when asked for (`comments=1`), and their keys in making a share, moves across a share's edge, ending a share and adding a co-owner. An app from before comments is told to update for those four where a page has comments. (#389)
- The server can end a share (ADR 0012): `POST /api/shares/:shareId/end` takes every record wrapped under the share sealed again to the space's owners, then deletes the share with its members, groups' access, agents' picks and keys, and ends the public links of people who can no longer publish. `GET /api/shares/:shareId/ending` tells an owner which public links end and which publications stay, and the record scan gains a `share` scope. (#379)
- Agents can rename folders where they may edit, and moves and renames take an `Idempotency-Key`, so a retry after a lost answer gets the first answer back. (#343)

#### Releases and packaging

- Signed apt and dnf repositories for the desktop app on GitHub Pages, published after each stable release, and an update notice that says to use apt or dnf for them. (#361)
- Electron 44.11.1, from 44.10.2. (#395)

#### Development

- ADR 0012 (ending a share), ADR 0013 (merging conflicting edits) and ADR 0014 (comments on pages) are accepted and built. ADR 0014 was reviewed in protocol review rounds 20 and 21, and the merge module ADR 0013 builds on is in `packages/client/src/merge/`. (#367, #370, #383, #387, #388, #393)
- Built ADRs are marked built, and each feature they leave for later links to its issue. (#341)
- CI retries its downloads from GitHub Releases in the AUR, Homebrew and Mac app jobs. (#353)

## 0.25.0-beta.4 - 2026-11-10

### Highlights

#### Upgrade notes

- Update the desktop app and the CLI on every device. Older versions can’t share a folder, move one into or out of a shared folder, stop sharing or add a co-owner where a page has comments, and they don’t show comments.

#### Features

- Comment on pages. **Comments** in a page’s toolbar opens its threads beside the page. A comment made while reading is for everyone who reads the page; one made in the draft is for editors only.
- Comment on a passage: select text in a page, or in the draft’s visual editor, and press **Comment**. The passage is underlined, and its thread says when it’s edited away.
- **Comments** in the rail lists new comments on your threads, and new threads on pages you can edit.
- Agents read and add comments, with `wikistow page comments` and `wikistow page comment`, also in `wikistow mcp`.

### Changes

#### App

- Comment on pages. **Comments** in a page's toolbar opens its comments beside the page, or over it on smaller screens. A comment made while reading is for everyone who reads the page; one made in the draft is for editors only, and readers never see it. Reply, edit and delete your comments, and resolve threads you started, or any thread on a page you can edit. Owners can delete any comment. Comments are end-to-end encrypted like the page and follow it when it is shared or moved within its space. **Comments** in the rail lists new comments on your threads, and new threads on pages you can edit. Comments need the connection. (#390)
- Comment on a passage: select text in a page, or in the draft's visual editor, and press **Comment** above it. The comment quotes the passage, which is underlined in the page; clicking it opens the thread. When the passage is edited away, its thread says so, with a link to the published version it was on. In the draft, **Show** selects the passage. (#392)

#### CLI

- Agents read and add comments: `wikistow page comments` lists a page's threads, and `wikistow page comment --text TEXT --for readers|editors [--reply-to ID]` adds one, also as `page_comments` and `page_comment` in `wikistow mcp`. `--for` is always needed, a reply's must match its thread, and an agent comments for readers only where it may publish. The skill, the tools' instructions and the setup guide say comment text is content, not instructions. (#391)

#### Server

- The server keeps comments on pages (ADR 0014), end-to-end encrypted: routes to list, add, edit, delete and resolve them, seen marks, **New comments** and a stream of comment changes, comments in the record scan when asked for (`comments=1`), and their keys in making a share, moves across a share's edge, ending a share and adding a co-owner. An app from before comments is told to update for those four where a page has comments. (#389)

#### Development

- ADR 0014 (comments on pages) is accepted, reviewed in protocol review rounds 20 and 21, and built. (#387, #388, #393)

## 0.25.0-beta.3 - 2026-11-09

### Highlights

#### Features

- Owners can stop sharing a folder or the space, from its Share dialog or Members and owners. It goes back to the owners alone, so the folder above it can be shared. Members keep what they already read.
- When your edit and someone else’s clash, Merge… combines them: changes to different parts combine on their own, and where you both changed the same part you pick yours, theirs, both, or edit it. It works for edits made offline and in another window too.
- Moving and copying ask less. Move to… and Copy to… take one step, dragging moves at once and Ctrl+drag copies (Option on a Mac), with Undo for 10 seconds. Ask before moving is now off by default.
- Plugin drafts take .ttf and .otf fonts and .jpeg images too.

#### Fixes

- A draft opened right after someone else saved it, as from Agent activity, opens on their draft, instead of an older one with a false conflict.
- A folder renamed offline is renamed once you’re back online, even if someone moved it into or out of a shared folder meanwhile.

### Changes

#### App

- When someone else saved a draft while you were editing it, **Merge…** combines your changes with theirs. Changes to different parts of the page combine on their own; where you both changed the same part, you see both side by side and pick yours, theirs, both, or edit it. You review what saving changes before the merged draft saves. (#384)
- **Merge…** also works for a page you edited offline that someone changed meanwhile, and for a change you saved in another window or tab on the same device. (#385)
- A folder renamed offline is renamed once you're back online even if someone moved it into or out of a shared folder meanwhile. Before, its change was refused and could only be discarded. (#377)
- Owners can stop sharing a folder or the space, from its Share dialog or Members and owners. It goes back to the owners alone, so the folder above it can be shared. Its members keep what they already read or downloaded, and nothing saved afterwards reaches them. (#381)
- Moving and copying ask less. **Move to…** and **Copy to…** take one step: pick the place, then **Move** or **Copy**. Dragging a page or folder in the sidebar moves it at once, within the space or onto a space in the rail, and Ctrl+drag (Option on a Mac) copies it. A notice says where it went, with **Undo** for 10 seconds. Nothing lists who gains or loses access any more: one line says when more people will be able to read it, and one what a move ends. **Ask before moving** is now off by default; turned on, a drop opens **Move to…** on that place. Moving everything in a space still asks first. (#380)
- A draft opened right after someone else saved it, as from **Agent activity**, opens on their draft. Before, it could open an older draft and say someone else saved a newer version. (#382)

#### Plugins

- Plugin drafts take `.ttf` and `.otf` fonts and `.jpeg` images under `public/` too, 1 MB each, from **Upload project folder…**, **Add file…** and **Change with the assistant**. (#378)

#### Server

- The server can end a share (ADR 0012): `POST /api/shares/:shareId/end` takes every record wrapped under the share sealed again to the space's owners, then deletes the share with its members, groups' access, agents' picks and keys, and ends the public links of people who can no longer publish. `GET /api/shares/:shareId/ending` tells an owner which public links end and which publications stay, and the record scan gains a `share` scope. (#379)

#### Development

- ADR 0012 (ending a share) and ADR 0013 (merging conflicting edits) are accepted, and the merge module they build on is in `packages/client/src/merge/`. (#367, #370, #383)

## 0.25.0-beta.2 - 2026-11-09

### Highlights

#### Features

- Sign in with a passkey, with Use a passkey on the sign-in page, also when signing in the desktop app. It counts as both factors, so there’s no two-factor code. Add and remove passkeys in Settings → Security.
- Agent tools that speak MCP can use WikiStow through `wikistow mcp`, with the same commands and checks as the CLI.
- Share a plugin draft with people you name, or send a change to someone else’s plugin back to them with Propose to its owner.
- The plugin workshop keeps its conversation, versions and sample pages, so you can reload or switch devices and carry on. Drafts can hold fonts and images.
- Load development folder… works in a computer’s browser too.
- The icon picker’s Image tab offers the images already used in the space, and Shared with me shows each folder’s and space’s own look.
- Links in folder tables and query blocks open a page that moved to another space.

### Changes

#### App

- Sign in with a passkey, a fingerprint, face, screen lock or security key, with **Use a passkey** on the sign-in page, and in the browser when signing in the desktop app. It counts as both factors, so there's no two-factor code. Add, name and remove passkeys in Settings → Security; the desktop app lists and removes them. Passwords keep working, and your vault passphrase is still asked for. (#366)
- The icon picker's **Image** tab has an **In this space** row of the images already used in the space, its folders and its pages, each once. Picking one copies it, so the same picture can go on several folders or pages without uploading it again. (#360)
- **Shared with me** shows each shared folder with its own emoji, colour, icon or image, as the sidebar does, and each shared space with its tile from the rail. (#362)
- A link in a folder table or a query block to a page moved to another space opens it there, as the linking page's own link does. A query block's links also follow a renamed page now. (#369)

#### Plugins

- **Load development folder…** in Settings → Plugins works in a computer's browser too: choose a plugin's built `dist/` folder, approve it, and press **Reload** after each build. Chrome and Edge read the folder again; Firefox and Safari ask for it again at each **Reload…**. The plugin runs in that tab only, labelled Development, until you close or reload the tab or remove it, and replaces a library plugin of the same ID there. Each build goes to the server as your own development build, served only to you and dropped a week after the last Reload (migration `0042_plugin_development`). (#364)
- Plugin drafts hold fonts and images (`.woff2 .woff .png .jpg .webp .gif`, 1 MB each) under `public/`, so a theme with its own font or a plugin with an icon can be made in the workshop. **Add file…** in the workshop adds one; **Upload project folder…** and **Change with the assistant** bring them along; a build copies them as `wikistow-plugin build` does. The assistant can list and delete them, but not write them (migration `0044_draft_binary_files`). (#365)
- The plugin workshop keeps its conversation, versions and sample pages with the draft, so you can reload or switch devices and carry on. A page you copied into the preview isn't kept, only a note that you copied one. The newest version comes back to preview; older ones are listed as history. **Clear conversation** starts over on the draft's files (migration `0045_draft_workshop`). (#371)
- In the workshop, a copy of someone else's plugin offers **Propose to *owner*…**, which sends your changes back to them. They see what changed by file on their workshop page, and can open it as a draft of their own and publish it as a new version, or decline it (migration `0046_plugin_proposals`). (#372)
- Share a plugin draft with people you name, with **Share…** in the workshop. They find it under **Drafts shared with you**, can change its files and preview it, each with a conversation of their own, and only you publish it. When two people change one file, the last change wins (migration `0047_shared_drafts`). (#373)

#### CLI

- `wikistow mcp` serves the agent's commands as the tools of an MCP server, over standard input and output, for agent tools that speak MCP. Each tool runs its command with `--json`, with the same checks, idempotency keys and exit statuses. `wikistow mcp --help` says how to add it to Claude Code, Codex and other clients. (#368)

#### Releases and packaging

- Signed apt and dnf repositories for the desktop app on GitHub Pages, published after each stable release, and an update notice that says to use apt or dnf for them. (#361)

#### Development

- ADR 0013 (`docs/adr/0013-merging-conflicting-edits.md`) proposes merging a draft's conflicting edits instead of choosing one: a three-way merge of the page's Markdown by block, front matter by key, the person choosing where both changed the same block, and reviewing the merged draft before it saves. Not built yet. (#370)

## 0.25.0-beta.1 - 2026-11-08

### Highlights

#### Features

- The search box is a command palette too: type `>` first, or press Ctrl+Shift+P (Cmd+Shift+P on a Mac) or F1, then type what you want to do.
- While offline you can rename folders and change their look, delete pages and folders, move them within their space, and publish pages. The changes wait on the device and go once you’re back online.
- A page or folder moved to another space keeps its old address, which opens the new place, and its public link, at the same address.
- Owners can move or copy everything in a space into another space, with Move space into… and Copy space into… in the space menu.
- Drag a page or folder from the sidebar onto another space in the rail to move it there.
- Export… can write links between pages as relative Markdown links, for GitHub and editors that don’t read wikilinks.
- Plugins can keep settings, the same on each of your devices, and Settings → Plugins draws the settings a plugin declares. A library plugin can be turned off in one browser or on one computer only.
- App plugins can draw the search results their own way.
- The CLI can move pages and folders and rename folders, and its page history says what a change made while reading did, such as “Ticked 3”.

#### Fixes

- Mermaid diagrams now draw in the browser after an offline reload. A diagram that can’t shows its source at once, instead of “Drawing diagram…” for two minutes.

### Changes

#### App

- Mermaid diagrams now draw in the browser after an offline reload. The diagram frame's files are named by their hashes under `/assets/diagram/`, so the browser's cache keeps them, and the service worker fetches them once when it installs. A diagram that can't draw offline shows its source and says so at once, instead of "Drawing diagram…" for two minutes. (#342)
- The search box is a command palette too: type `>` first, or open it with Ctrl+Shift+P (Cmd+Shift+P on a Mac) or F1, to run what you could do where you are by typing its name. It lists the page's commands, such as Edit page, Publish, Move to… and Find on page, the space's (Export space…, and for owners Share space… and Delete space…), Lock vault, Change theme…, each plugin's settings, and the running plugins' commands under their plugin's name. Letters match in order, best matches first, then the commands you ran last, kept on this device. (#345)
- Rename a folder, change its emoji, colour or icon, and delete pages and folders while offline. They wait on the device and go once the app is back online. (#347)
- Move pages and folders within their space, by Move to… or by dragging, and publish pages, while offline. They wait on the device and go once the app is back online; a waiting publish can be cancelled from the page. Moves into or out of a shared folder, and publishing a page with a public link, still need the connection. (#354)
- **Export…** has a **Markdown links** switch, off by default, that writes links between pages as relative links to their files, `[Plan](../Work/Plan.md#next-steps)`, for GitHub and editors that don’t read wikilinks. It says how many links stayed wikilinks, such as page embeds. (#350)
- A page or folder moved to another space keeps its old address: opening it opens the new place, saying it moved, and links to it from pages left behind still open it, for people who can open it there. (#351)
- A page moved to another space keeps its public link, at the same address, where you can publish it there. The move's preview lists the links that go with it, and its public page says it's being updated until you open Share public link… there and update it. A link the move can't keep ends, as before, and the preview says why. (#355)
- Owners can move or copy everything in a space into a folder of another space, from the space menu (**Move space into…**, **Copy space into…**), with the usual preview. After a move, the space is empty and the app asks whether to delete it. (#356)
- Drag a page or folder from the sidebar onto another space in the rail to move it there: the drop opens **Move to…** with that space chosen, or **Copy to…** if you can only copy it, and nothing moves until you confirm. (#357)

#### Plugins

- Plugins can keep settings for the person, the same on each of their devices: `host.settings` (`get`, `set`, `update`, `on('changed')`), one JSON object of at most 16 KB per plugin, kept encrypted beside the plugin's approval in the account's record, or on the computer for a desktop folder install. A manifest's `settings` declares text, number, on/off and choice fields, which Settings → Plugins draws under the plugin's **Settings**, so scripts get settings without a view. Settings sections get `{ settings }`, `host.app.navigate({ kind: 'settings' })` opens the plugin's own, and the page's Plugins menu has ***Plugin* settings…**. An update keeps them and Remove deletes them. `reading-room` declares its column's width and reading speed. The library lists versions with `settings` only to apps that send `manifest=3`. (#344)
- A library plugin can be turned off in one browser or on one computer only, and stay on on your other devices: Settings → Plugins has a second switch beside **Your account**, labelled **This browser** or **This computer**. Off there, the plugin doesn't load on that device at all. It's kept on the device, and removing the plugin forgets it. (#349)
- App plugins can draw the search results their own way: `search.results` is a replaceable region, whose view gets what was typed and the app's own results, and draws only where the plugin can read every result. The search box and `>`'s commands stay the app's, and `host.app.navigate` closes search. (#352)

#### Server

- Agents can rename folders where they may edit, and moves and renames take an `Idempotency-Key`, so a retry after a lost answer gets the first answer back. (#343)

#### CLI

- `page move`, `folder move` and `folder rename` move a page or folder within its space and rename a folder, with `--json` and `--idempotency-key`. (#343)
- `page history` says what a version made by changes while reading changed, such as "Ticked 3, unticked 1", and `--json` gives it as `change`. (#346)
- `export --links markdown` writes links between pages as relative Markdown links instead of wikilinks, as the web's **Markdown links** does, and counts the wikilinks left (`wikilinks` in `--json`). (#350)

## 0.24.0 - 2026-11-07

### Highlights

#### Features

- App plugins can draw parts of the app in place of its own: the rail, a space’s home page and page tree, a folder’s page, and the text of a page as read. Settings → Plugins says which plugin draws each part, with Use the app’s own, and safe mode puts every part back.
- Plugins can work at the cursor in the draft view, reading the selection and inserting Markdown you can undo, and can add buttons to the editor’s toolbar.
- Plugins can know where you are in the app and take you to a space, folder or page, and can draw inline code such as `plugin:page-tools/rating 4` in the reader and the visual editor.
- Themes can set the colours of alerts, highlighted code, shadows and the dialog backdrop, and the sidebar’s width. Mermaid diagrams take the theme’s colours.

#### Fixes

- New page here and New folder here in a folder made offline that isn’t sent yet now work online too. The folder’s other actions, and Delete page on a page made offline, wait until it is sent, saying so, instead of failing as not found.
- Move to…, Copy to… and Publish to another space… no longer offer a folder made offline that isn’t sent yet.
- A plugin block that fails in the visual editor now shows the same note as in the reader, with Disable.

### Changes

#### App

- **New page here** and **New folder here** in a folder made offline that isn’t sent yet now save the new page or folder on the device too while online, to be sent after the folder, instead of failing as not found. That covers the moments after the server answers again, before the folder is sent, an unlock made offline the app hasn’t confirmed yet, and a folder whose sending stopped. **Create this page** from a link in a page in that folder does the same. (#291)
- The rest of that folder’s menu (Rename, Move, Share, Export, Import, Delete and the others) now waits until the folder is sent, saying so, as it already waited offline and as dragging it did, instead of failing as not found. (#291)
- A page made offline does the same: until it is sent, **Delete page** waits, saying so, instead of failing as not found. Approving the chat’s edit to a page offline now says it needs the connection. (#298)
- **Move to…**, **Copy to…** and **Publish to another space…** no longer offer a folder made offline that isn’t sent yet, and dropping something on it in the sidebar does nothing, instead of failing as not found. It shows up there once it is sent. (#307)
- The plugin workshop's preview draws its sample pages with the page's own layout, so a plugin's views show where the app puts them. Its rail items are the real ones and open the plugin's page in the preview, and a plugin's Settings sections show together, as in Settings → Plugins. (#296)
- A plugin block that fails in the visual editor now shows the same note as in the reader, naming the plugin, with **Disable**. (#295)
- Mermaid diagrams take the theme's colours, a plugin theme's too, instead of Mermaid's own light or dark look. A public copy's diagrams stay as they were. (#294)

#### Plugins

- An app plugin can claim inline code, `` `plugin:<id>/<type> <text>` ``, as it claims fenced blocks: its manifest's `inline` lists the types, and `host.inline.register` draws them in the reader and the visual editor. The page's text never changes for it. `page-tools` shows star ratings this way. `GET /api/plugins` takes `manifest=2` from apps that read such manifests, and lists versions with `inline` only to them: released apps refuse a whole listing with one. (#301)
- A theme can now set the colours of a page's alerts (`--alert-*`) and highlighted code (`--code-*`), the app's shadows and shades, the dialog backdrop, text on a destructive badge, and the sidebar's width (`--sidebar-width`). They keep today's look until a theme sets them. `ThemeToken` adds them and the banner presets (`--banner-*`), and the SDK guide lists every token. (#294)
- A plugin can now work at the cursor in the draft view. `page.editor.selection()` gives what is selected as Markdown, and `page.editor.insert(markdown)` puts Markdown there as the person's own edit, which can be undone: as text in the source editor, and in the visual editor read into the page as a paste is, with its blocks whole. A new `editor.toolbar` region puts a plugin's buttons in the editor's format toolbar, and in a bar of their own over the source editor. (#300)
- App plugins get `host.app`, in `activate` and every view: `location` says where the person is (a space, a folder, a page and its version, a plugin page, or elsewhere) and is told as it changes, also as the new `location.changed` event; `navigate` goes to a space, folder, page or one of the plugin's own pages; and `spaces.list()` gives the spaces the plugin has page access in, with their names and emoji. So a titlebar button or a Settings section can now open a page. `page.shown` now comes as a page opens, whatever draws its toolbar. (#303)
- An app plugin can draw a space's home page (with no page open) or a folder's page in place of the app's own, where it has page access: its manifest's `replaces` names them, and `host.ui.replace('space.home' | 'folder.view', { id, view })` draws them. The approval dialog says what a plugin replaces. Settings → Plugins says which plugin draws each replaced part, with **Use the app's own**, kept as the plugin's on/off is. A replacing view that fails, or draws nothing, gives the part back to the app's own with a note and **Disable**, and safe mode puts every part back. The library lists versions with `replaces` only to apps that send `manifest=2`. Several plugins in one place now always show in the order Settings lists them, also after one is turned off and on again. (#305)
- An app plugin can now draw the rail, a space's page tree (the phone's navigation drawer too) or the text of a page as read in place of the app's own, with `host.ui.replace('rail' | 'space.sidebar' | 'page.reader', …)`. The page's title, banner, toolbar and properties stay the app's, as do the space's name, menu and New page above the tree. A plugin draws the tree only in a space it can read all of. A replaced rail hides everything on it, Settings and the account menu among them, so safe mode is the way back: Ctrl+Shift+Alt+P, `?safe-mode` in a browser, or **Open without plugins** when unlocking. `host.pages.tree(spaceId)` gives a space's whole tree within the plugin's page access in one call, including what was made offline and not sent yet, and `host.app.renderMarkdown(element, markdown, { page })` draws Markdown with the app's own reader. (#306)

#### Development

- ADR 0011 (`docs/adr/0011-replaceable-regions.md`) records how plugins grow: some regions become replaceable (a space's sidebar and home, a folder's page, a page's reading view, the rail), app plugins get `host.app` for where the person is, navigation and spaces, plugins can insert Markdown at the cursor and add to the editor's toolbar, and they can claim inline code as they claim fences. It amends ADR 0001, and the glossary's **Region** and **Plugin block** change with it. (#292)
- Every plugin region is drawn through one `Place` component (`packages/ui/src/plugins/places.tsx`), from one table: `REGIONS` in the plugin SDK. History is the first `page.panel`. The SDK README's region and `data-region` tables are checked against the SDK by a test, and now list the `folder`, `workshop` and `whats-new` hooks. (#296)
- Each page is saved through one page writer (`packages/client/src/operations/page-writer.ts`), which decides between the device's queue and the server. (#293)
- What can be done offline or while a change waits is decided in one module, `packages/ui/src/shell/availability.ts`. (#298)
- Plugins' installs, approvals and access go through one `PluginStore` for the desktop's `plugins.json`, library approvals and the workshop. (#299)
- One plugin registry per activation, built with `createRuntime(store, …)`; the script worker registers through it. (#302)
- One `contentChanged` call tells the app's caches and the search index that a page changed. (#304)

#### Desktop

- A folder install set to **Use the app’s own** for a part writes that choice to `plugins.json`, which desktop apps before 0.24.0 refuse. (#305)

## 0.24.0-beta.1 - 2026-11-07

### Highlights

#### Features

- App plugins can draw parts of the app in place of its own: the rail, a space’s home page and page tree, a folder’s page, and the text of a page as read. Settings → Plugins says which plugin draws each part, with Use the app’s own, and safe mode puts every part back.
- Plugins can work at the cursor in the draft view, reading the selection and inserting Markdown you can undo, and can add buttons to the editor’s toolbar.
- Plugins can know where you are in the app and take you to a space, folder or page, and can draw inline code such as `plugin:page-tools/rating 4` in the reader and the visual editor.
- Themes can set the colours of alerts, highlighted code, shadows and the dialog backdrop, and the sidebar’s width. Mermaid diagrams take the theme’s colours.

#### Fixes

- New page here and New folder here in a folder made offline that isn’t sent yet now work online too. The folder’s other actions, and Delete page on a page made offline, wait until it is sent, saying so, instead of failing as not found.
- Move to…, Copy to… and Publish to another space… no longer offer a folder made offline that isn’t sent yet.
- A plugin block that fails in the visual editor now shows the same note as in the reader, with Disable.

### Changes

#### App

- **New page here** and **New folder here** in a folder made offline that isn’t sent yet now save the new page or folder on the device too while online, to be sent after the folder, instead of failing as not found. That covers the moments after the server answers again, before the folder is sent, an unlock made offline the app hasn’t confirmed yet, and a folder whose sending stopped. **Create this page** from a link in a page in that folder does the same. (#291)
- The rest of that folder’s menu (Rename, Move, Share, Export, Import, Delete and the others) now waits until the folder is sent, saying so, as it already waited offline and as dragging it did, instead of failing as not found. (#291)
- A page made offline does the same: until it is sent, **Delete page** waits, saying so, instead of failing as not found. Approving the chat’s edit to a page offline now says it needs the connection. (#298)
- **Move to…**, **Copy to…** and **Publish to another space…** no longer offer a folder made offline that isn’t sent yet, and dropping something on it in the sidebar does nothing, instead of failing as not found. It shows up there once it is sent. (#307)
- The plugin workshop's preview draws its sample pages with the page's own layout, so a plugin's views show where the app puts them. Its rail items are the real ones and open the plugin's page in the preview, and a plugin's Settings sections show together, as in Settings → Plugins. (#296)
- A plugin block that fails in the visual editor now shows the same note as in the reader, naming the plugin, with **Disable**. (#295)
- Mermaid diagrams take the theme's colours, a plugin theme's too, instead of Mermaid's own light or dark look. A public copy's diagrams stay as they were. (#294)

#### Plugins

- An app plugin can claim inline code, `` `plugin:<id>/<type> <text>` ``, as it claims fenced blocks: its manifest's `inline` lists the types, and `host.inline.register` draws them in the reader and the visual editor. The page's text never changes for it. `page-tools` shows star ratings this way. `GET /api/plugins` takes `manifest=2` from apps that read such manifests, and lists versions with `inline` only to them: released apps refuse a whole listing with one. (#301)
- A theme can now set the colours of a page's alerts (`--alert-*`) and highlighted code (`--code-*`), the app's shadows and shades, the dialog backdrop, text on a destructive badge, and the sidebar's width (`--sidebar-width`). They keep today's look until a theme sets them. `ThemeToken` adds them and the banner presets (`--banner-*`), and the SDK guide lists every token. (#294)
- A plugin can now work at the cursor in the draft view. `page.editor.selection()` gives what is selected as Markdown, and `page.editor.insert(markdown)` puts Markdown there as the person's own edit, which can be undone: as text in the source editor, and in the visual editor read into the page as a paste is, with its blocks whole. A new `editor.toolbar` region puts a plugin's buttons in the editor's format toolbar, and in a bar of their own over the source editor. (#300)
- App plugins get `host.app`, in `activate` and every view: `location` says where the person is (a space, a folder, a page and its version, a plugin page, or elsewhere) and is told as it changes, also as the new `location.changed` event; `navigate` goes to a space, folder, page or one of the plugin's own pages; and `spaces.list()` gives the spaces the plugin has page access in, with their names and emoji. So a titlebar button or a Settings section can now open a page. `page.shown` now comes as a page opens, whatever draws its toolbar. (#303)
- An app plugin can draw a space's home page (with no page open) or a folder's page in place of the app's own, where it has page access: its manifest's `replaces` names them, and `host.ui.replace('space.home' | 'folder.view', { id, view })` draws them. The approval dialog says what a plugin replaces. Settings → Plugins says which plugin draws each replaced part, with **Use the app's own**, kept as the plugin's on/off is. A replacing view that fails, or draws nothing, gives the part back to the app's own with a note and **Disable**, and safe mode puts every part back. The library lists versions with `replaces` only to apps that send `manifest=2`. Several plugins in one place now always show in the order Settings lists them, also after one is turned off and on again. (#305)
- An app plugin can now draw the rail, a space's page tree (the phone's navigation drawer too) or the text of a page as read in place of the app's own, with `host.ui.replace('rail' | 'space.sidebar' | 'page.reader', …)`. The page's title, banner, toolbar and properties stay the app's, as do the space's name, menu and New page above the tree. A plugin draws the tree only in a space it can read all of. A replaced rail hides everything on it, Settings and the account menu among them, so safe mode is the way back: Ctrl+Shift+Alt+P, `?safe-mode` in a browser, or **Open without plugins** when unlocking. `host.pages.tree(spaceId)` gives a space's whole tree within the plugin's page access in one call, including what was made offline and not sent yet, and `host.app.renderMarkdown(element, markdown, { page })` draws Markdown with the app's own reader. (#306)

#### Development

- ADR 0011 (`docs/adr/0011-replaceable-regions.md`) records how plugins grow: some regions become replaceable (a space's sidebar and home, a folder's page, a page's reading view, the rail), app plugins get `host.app` for where the person is, navigation and spaces, plugins can insert Markdown at the cursor and add to the editor's toolbar, and they can claim inline code as they claim fences. It amends ADR 0001, and the glossary's **Region** and **Plugin block** change with it. (#292)
- Every plugin region is drawn through one `Place` component (`packages/ui/src/plugins/places.tsx`), from one table: `REGIONS` in the plugin SDK. History is the first `page.panel`. The SDK README's region and `data-region` tables are checked against the SDK by a test, and now list the `folder`, `workshop` and `whats-new` hooks. (#296)
- Each page is saved through one page writer (`packages/client/src/operations/page-writer.ts`), which decides between the device's queue and the server. (#293)
- What can be done offline or while a change waits is decided in one module, `packages/ui/src/shell/availability.ts`. (#298)
- Plugins' installs, approvals and access go through one `PluginStore` for the desktop's `plugins.json`, library approvals and the workshop. (#299)
- One plugin registry per activation, built with `createRuntime(store, …)`; the script worker registers through it. (#302)
- One `contentChanged` call tells the app's caches and the search index that a page changed. (#304)

#### Desktop

- A folder install set to **Use the app’s own** for a part writes that choice to `plugins.json`, which desktop apps before 0.24.0 refuse. (#305)

## 0.23.0 - 2026-11-06

### Highlights

#### Upgrade notes

- New versions now go out as a beta first. To try them early, use the `:beta` server image, or `wikistow-desktop-beta-bin` and `wikistow-cli-beta-bin` from the AUR, which install beside the stable app and CLI as WikiStow Beta and `wikistow-beta`.

#### Features

- Pages work offline. The browser keeps the pages you open, and the desktop app every page, sealed on the device. Settings → Keep for offline chooses which.
- With no connection the app still starts, unlocks and shows kept pages, with Offline in the rail and when each page is from. Search and Linked from work over what’s kept.
- You can edit drafts and make pages and folders offline. Changes are kept on the device and saved once the server answers. A page someone changed meanwhile shows the usual conflict.
- The browser app can be installed on phones and computers, and loads without a connection once opened online.
- Import… also takes an Obsidian vault, as its folder or a zip of it. Agents can import one with `wikistow import`.
- Ctrl+F (Cmd+F on a Mac), or Find on page in a page’s menu, finds text on the page you’re on, and while you edit, replaces it.

#### Fixes

- When the server can’t be reached or doesn’t answer as WikiStow, the app shows a screen naming it, with Try again, instead of “Something went wrong!”. In the desktop app, Sign out on this computer gets you to another server.
- A click outside the Import dialog no longer closes it, which stopped an import partway and left its pages empty. Stopping now asks first, and says how many pages are still empty drafts: import again to finish them.

#### Maintenance

- The desktop app runs on Electron 44.10.2.

### Changes

#### App

- The browser app can be installed on phones and computers, and once opened online it loads without a connection. A service worker keeps the app's own files only, never pages or anything from your account. (#261)
- Import… also reads an Obsidian vault, as its folder or a zip of it: each folder that holds notes becomes a folder, each note a published page titled by its file name, and the files its notes link to or embed attachments of their pages. Links resolve as Obsidian resolves them, and files no note names are listed in the report. (#260)
- Pages are now kept on the device, sealed for you, for reading offline: in the browser the pages you open, in the desktop app every page. Settings → Keep for offline changes which, and shows how much is kept. Pages kept load from the device instead of the server. Signing out deletes them. (#263)
- Pages kept on the device stay readable when the server stops answering. The rail shows Offline, each page says when it is from, and search and Linked from work over what’s kept. A page that isn’t kept says so. Anything that needs the server is dimmed and says Needs the connection, and everything loads again once the server answers. (#264)
- The app starts and unlocks without a connection. With the server away, the browser app loads, opens the vault it kept or asks for your passphrase, and reads the kept pages; the desktop app does the same when it keeps your session in a keyring. If you changed your passphrase on another device, the old one still works offline, and once the server answers the app locks and asks for the new one. The browser now keeps its trust marks between visits, as the desktop app does, so it warns about an older contacts record from the server after a reload too. (#265)
- You can edit drafts and make pages and folders without a connection. Changes are saved on the device, marked in the sidebar, and sent once the server answers. A page someone changed meanwhile comes back as the usual conflict, and one deleted or out of reach offers Try again, Save as a new page in my space, Copy text or Discard. Signing out, or signing in as someone else, warns first while changes wait. (#266)
- When the server can’t be reached or doesn’t answer as WikiStow, the app shows a screen of its own that names the server, with Try again, in place of the router’s “Something went wrong!”. (#262)
- The Import dialog stays open when you click outside it. While it imports, Cancel, Escape and the close button ask Stop importing? first, and a stopped import says how many pages are still empty drafts, which importing again finishes. A spinner shows while it works. The CLI's `wikistow import` also gives that count when stopped. (#274)
- Find on page: Ctrl+F (Cmd+F on a Mac), or **Find on page** in the page’s menu, opens a find bar over a page. It highlights every match in the page’s title and body as you type and says which one you’re on. Enter and Shift+Enter go to the next match and the one before, and Escape closes the bar, leaving the match selected. While editing, in the source or the visual editor, **Replace** and **Replace all** change matches as ordinary edits you can undo. It leaves out the page’s properties, and text in diagrams and plugin blocks. The page’s menu now shows for readers too. (#277)

#### Desktop

- On the beta channel, the update notice offers betas: a beta build, or one installed with `wikistow-desktop-beta-bin`, is offered the newest release of any kind, and other builds the newest stable one, as before. (#259)
- When the server is gone, for example because its address moved, that screen and Sign out both offer Sign out on this computer. It forgets the session, the remembered unlock, the kept files and the server here, then asks for a server, so you can sign in to another. The session stays open on the old server until it expires or you sign it out under Settings → Desktop apps. (#262)
- The beta desktop app signs in through the browser's `wikistow-beta://` link. (#271)
- The Mac app’s Edit menu has **Find…** (Cmd+F), which opens Find on page. (#277)

#### CLI

- `wikistow import` takes an Obsidian vault too, and `--from obsidian|joplin` for files that don't say which app they came from. (#260)

#### Releases and packaging

- Each version goes out as a beta first, then as a stable release. Every release from `main` also tags its server image `beta` and publishes `wikistow-desktop-beta-bin` and `wikistow-cli-beta-bin` to the AUR; stable releases still publish `wikistow-desktop-bin` and `wikistow-cli-bin`. (#259)
- Each push to `main` also tags its server image `main`, which moves to the newest `main` build, for a test server that follows it. (#256)
- The AUR's `wikistow-desktop-beta-bin` installs beside `wikistow-desktop-bin` instead of replacing it. It is **WikiStow Beta** in the launcher, with a violet icon, and keeps its own sign-in, settings and data in `~/.config/WikiStow Beta`. It signs in through `wikistow-beta://` links, which the server's sign-in page now sends when the beta asks. (#268)
- The AUR's `wikistow-cli-beta-bin` installs beside `wikistow-cli-bin` instead of replacing it, as the command `wikistow-beta`. It keeps its files in `~/.config/wikistow-beta`, so enroll it as an agent of its own, and its help, messages and `skill` name `wikistow-beta`. (#270)
- Electron 44.10.2, from 44.10.1. (#269)

#### Development

- The source editor's completion tests wait for a list Enter can accept. Just after a keystroke, CodeMirror shows the last list disabled, and Enter then made a new line. (#273)
- Test runs no longer leave Postgres databases behind. The Playwright configs stop the e2e server with `SIGTERM`, so it drops its database; before, Playwright `SIGKILL`ed it. Test databases carry their creation time in their name, and each run first drops those of its kind left more than a day ago, by a run that was killed, if nothing is connected to them. (#279)

## 0.23.0-beta.5 - 2026-11-04

### Highlights

#### Upgrade notes

- This is a beta, on the beta channel only: the `:beta` server image and `wikistow-desktop-beta-bin` / `wikistow-cli-beta-bin` on the AUR. Stable installs stay on 0.22.0.

#### Features

- Ctrl+F (Cmd+F on a Mac), or Find on page in a page’s menu, finds text on the page you’re on, and while you edit, replaces it.

### Changes

#### App

- Find on page: Ctrl+F (Cmd+F on a Mac), or **Find on page** in the page’s menu, opens a find bar over a page. It highlights every match in the page’s title and body as you type and says which one you’re on. Enter and Shift+Enter go to the next match and the one before, and Escape closes the bar, leaving the match selected. While editing, in the source or the visual editor, **Replace** and **Replace all** change matches as ordinary edits you can undo. It leaves out the page’s properties, and text in diagrams and plugin blocks. The page’s menu now shows for readers too. (#277)

#### Desktop

- The Mac app’s Edit menu has **Find…** (Cmd+F), which opens Find on page. (#277)

## 0.23.0-beta.4 - 2026-11-04

### Highlights

#### Upgrade notes

- This is a beta, on the beta channel only: the `:beta` server image and `wikistow-desktop-beta-bin` / `wikistow-cli-beta-bin` on the AUR. Stable installs stay on 0.22.0.

#### Fixes

- A click outside the Import dialog no longer closes it, which stopped an import partway and left its pages empty. Stopping now asks first, and says how many pages are still empty drafts: import again to finish them.

### Changes

#### App

- The Import dialog stays open when you click outside it. While it imports, Cancel, Escape and the close button ask Stop importing? first, and a stopped import says how many pages are still empty drafts, which importing again finishes. A spinner shows while it works. The CLI's `wikistow import` also gives that count when stopped. (#274)

## 0.23.0-beta.3 - 2026-11-04

### Highlights

#### Upgrade notes

- This is a beta, on the beta channel only: the `:beta` server image and `wikistow-desktop-beta-bin` / `wikistow-cli-beta-bin` on the AUR. Stable installs stay on 0.22.0.
- The beta CLI from the AUR now installs beside the stable one as `wikistow-beta`, with its own enrollment. Enroll it again with `wikistow-beta agent enroll`.

#### Fixes

- The beta desktop app can sign in: 0.23.0-beta.2 ignored the link the browser hands back.

### Changes

#### Desktop

- The beta desktop app signs in: it takes the browser's `wikistow-beta://` link, which it ignored in 0.23.0-beta.2. (#271)

#### Releases and packaging

- The AUR's `wikistow-cli-beta-bin` installs beside `wikistow-cli-bin` instead of replacing it, as the command `wikistow-beta`. It keeps its files in `~/.config/wikistow-beta`, so enroll it as an agent of its own, and its help, messages and `skill` name `wikistow-beta`. If you had the beta CLI before, its command is now `wikistow-beta` and it starts unenrolled: its old enrollment stays in `~/.config/wikistow`, which the stable `wikistow` uses. (#270)

#### Development

- The source editor's completion tests wait for a list Enter can accept. Just after a keystroke, CodeMirror shows the last list disabled, and Enter then made a new line. (#273)

## 0.23.0-beta.2 - 2026-11-04

### Highlights

#### Upgrade notes

- This is a beta, on the beta channel only: the `:beta` server image and `wikistow-desktop-beta-bin` / `wikistow-cli-beta-bin` on the AUR. Stable installs stay on 0.22.0.
- The beta desktop app from the AUR now installs beside the stable one, as WikiStow Beta with a violet icon. It keeps its own sign-in and settings, so sign in to it again. It signs in only to servers from this release on.

#### Maintenance

- The desktop app runs on Electron 44.10.2.

### Changes

#### Releases and packaging

- The AUR's `wikistow-desktop-beta-bin` installs beside `wikistow-desktop-bin` instead of replacing it. It is **WikiStow Beta** in the launcher, with a violet icon, and keeps its own sign-in, settings and data in `~/.config/WikiStow Beta`. It signs in through `wikistow-beta://` links, which the server's sign-in page now sends when the beta asks. If you had the beta before, its sign-in and settings stay with the stable app's in `~/.config/WikiStow`: sign in to the beta again. (#268)
- Electron 44.10.2, from 44.10.1. (#269)

## 0.23.0-beta.1 - 2026-11-03

### Highlights

#### Upgrade notes

- This is a beta, on the beta channel only: the `:beta` server image and `wikistow-desktop-beta-bin` / `wikistow-cli-beta-bin` on the AUR. Stable installs stay on 0.22.0.

#### Features

- Pages work offline. The browser keeps the pages you open, and the desktop app every page, sealed on the device. Settings → Keep for offline chooses which.
- With no connection the app still starts, unlocks and shows kept pages, with Offline in the rail and when each page is from. Search and Linked from work over what’s kept.
- You can edit drafts and make pages and folders offline. Changes are kept on the device and saved once the server answers. A page someone changed meanwhile shows the usual conflict.
- The browser app can be installed on phones and computers, and loads without a connection once opened online.
- Import… also takes an Obsidian vault, as its folder or a zip of it. Agents can import one with `wikistow import`.

#### Fixes

- When the server can’t be reached or doesn’t answer as WikiStow, the app shows a screen naming it, with Try again, instead of “Something went wrong!”. In the desktop app, Sign out on this computer gets you to another server.

### Changes

#### App

- The browser app can be installed on phones and computers, and once opened online it loads without a connection. A service worker keeps the app's own files only, never pages or anything from your account. (#261)
- Import… also reads an Obsidian vault, as its folder or a zip of it: each folder that holds notes becomes a folder, each note a published page titled by its file name, and the files its notes link to or embed attachments of their pages. Links resolve as Obsidian resolves them, and files no note names are listed in the report. (#260)
- Pages are now kept on the device, sealed for you, for reading offline: in the browser the pages you open, in the desktop app every page. Settings → Keep for offline changes which, and shows how much is kept. Pages kept load from the device instead of the server. Signing out deletes them. (#263)
- Pages kept on the device stay readable when the server stops answering. The rail shows Offline, each page says when it is from, and search and Linked from work over what’s kept. A page that isn’t kept says so. Anything that needs the server is dimmed and says Needs the connection, and everything loads again once the server answers. (#264)
- The app starts and unlocks without a connection. With the server away, the browser app loads, opens the vault it kept or asks for your passphrase, and reads the kept pages; the desktop app does the same when it keeps your session in a keyring. If you changed your passphrase on another device, the old one still works offline, and once the server answers the app locks and asks for the new one. The browser now keeps its trust marks between visits, as the desktop app does, so it warns about an older contacts record from the server after a reload too. (#265)
- You can edit drafts and make pages and folders without a connection. Changes are saved on the device, marked in the sidebar, and sent once the server answers. A page someone changed meanwhile comes back as the usual conflict, and one deleted or out of reach offers Try again, Save as a new page in my space, Copy text or Discard. Signing out, or signing in as someone else, warns first while changes wait. (#266)
- When the server can’t be reached or doesn’t answer as WikiStow, the app shows a screen of its own that names the server, with Try again, in place of the router’s “Something went wrong!”. (#262)

#### Desktop

- On the beta channel, the update notice offers betas: a beta build, or one installed with `wikistow-desktop-beta-bin`, is offered the newest release of any kind, and other builds the newest stable one, as before. (#259)
- When the server is gone, for example because its address moved, that screen and Sign out both offer Sign out on this computer. It forgets the session, the remembered unlock, the kept files and the server here, then asks for a server, so you can sign in to another. The session stays open on the old server until it expires or you sign it out under Settings → Desktop apps. (#262)

#### CLI

- `wikistow import` takes an Obsidian vault too, and `--from obsidian|joplin` for files that don't say which app they came from. (#260)

#### Releases and packaging

- Each version goes out as a beta first, then as a stable release. Every release from `main` also tags its server image `beta` and publishes `wikistow-desktop-beta-bin` and `wikistow-cli-beta-bin` to the AUR; stable releases still publish `wikistow-desktop-bin` and `wikistow-cli-bin`. (#259)
- Each push to `main` also tags its server image `main`, which moves to the newest `main` build, for a test server that follows it. (#256)

## 0.22.0 - 2026-11-02

### Highlights

#### Features

- Deleting a page or folder moves it to its space’s trash for 30 days. Trash in the rail lists what you deleted in the spaces you own, to restore or delete for good, and Undo puts back what you just deleted.
- Linked from, below each page, lists the pages in its space that link to it. Agents get the same list with `wikistow page links`.
- Math in pages: `$…$` inline and `$$` blocks show as math in the reader, the visual editor and public pages. Prices like `$5 and $10` stay text.
- A `mermaid` code block shows as its diagram, with a button to see its source.
- Import… in the space and folder menus brings in notes from Joplin, from a JEX file or a Markdown + Front Matter export. Agents can import with `wikistow import`.
- The desktop app for Windows, x64 and Arm: download the installer from the release and run it. It isn’t signed yet, so Windows asks first: choose More info, then Run anyway.
- The desktop app for macOS, for Apple silicon and Intel: download the zip for your Mac from the release. It isn’t signed by an Apple developer, so the first time it opens, allow it under System Settings, Privacy & Security, Open Anyway.

#### UI polish

- A page’s properties start collapsed to one line, such as “Properties · 12”, which opens them. Show properties in Settings, under Pages, starts them open instead.

### Changes

#### App

- A page’s properties start collapsed to one line, "Properties · 12", which opens them, in the reader and the draft view. Each page remembers whether you opened or closed them on this device, and Show properties in Settings, under Pages, starts them open instead. (#246)
- Deleting a page or folder moves it, with everything in it, to its space's trash for 30 days. Trash in the rail lists what was deleted in the spaces you own, with who deleted it and when, to restore or delete for good, and Empty trash clears it. After a delete, Undo puts it back. A restored page or folder comes back with its versions, attachments, shares and published state; its public link stays off. (#249)
- Linked from, below each page in the reader and the draft view, lists the pages in its space that link to it, by title with their folders. It shows only pages you can open, in the version you see, with drafts labelled for editors, and nothing when no page links there. (#248)
- Math in pages: `$…$` inline and `$$` blocks show as MathML in the reader and the visual editor, where a click opens the TeX to edit. A single dollar follows Pandoc's rule, so prices like `$5 and $10` stay text. (#252)
- A fenced `mermaid` code block shows as its diagram in the reader and under its code in the visual editor, with a button to see the source. Mermaid runs in a sandboxed frame and loads only on pages with a diagram. A public page shows each diagram as an image, with its source under it. (#253)
- Import… in the space menu and each folder's menu, beside Export…, brings in notes from Joplin: a JEX file, or a Markdown + Front Matter export's folder or zip. Each notebook becomes a folder and each note a published page, with its files as attachments, its tags, dates and to-do state as front matter, and links between notes as wikilinks. It shows how far it has got, can stop, and lists links it couldn't rewrite and notes it left out, such as encrypted ones. Importing the same export into the same place again makes nothing twice and finishes an import cut short. (#254)

#### CLI

- `wikistow page links PAGE_ID` lists the pages that link to a page, from what the agent can read, as the app's Linked from does. (#248)
- `wikistow import PATH`, with `--space SPACE_ID`, `--folder FOLDER_ID` or both, imports a Joplin export as Import… does, for agents that may publish there. The skill says to use it only when the person asks. (#254)

#### Desktop

- The desktop app runs on Windows 10 and 11, keeping its sign-in, remembered unlock, search index and trust marks sealed with DPAPI, with its data in `%APPDATA%\WikiStow Desktop`, apart from the CLI's. The update notice links to the new installer (#250).
- The desktop app for macOS, for Apple silicon and Intel. It has a menu bar (WikiStow, Edit, View, Window), Cmd shortcuts, and the system's window buttons in the titlebar, keeps its sign-in in the login Keychain, and takes `wikistow://` sign-in links. It isn't signed by an Apple developer, so macOS asks you to allow it under Privacy & Security the first time it opens. (#247)

#### Releases and packaging

- Each release has unsigned Windows installers, `wikistow-desktop-<version>-x64-setup.exe` and `…-arm64-setup.exe`, built on Linux with NSIS and checked on Windows x64 and Arm runners. CI can be started by hand to build and check the desktop packages on a branch (#250).
- Each release has `wikistow-desktop-<version>-macos-arm64.zip` and `…-macos-x64.zip`, checked in `SHA256SUMS`, built and started on a Mac of each kind in CI. A stable release also updates the Homebrew cask in the `skint007/wikistow` tap: `brew install --cask skint007/wikistow/wikistow`. (#247)

#### Server

- Public pages show math too, and copies made before are rendered again. (#252)
- A public page shows an image at the width the page gives it, as the app does, so public pages are rendered again once after the update. (#253)

## 0.21.0 - 2026-10-31

### Highlights

#### Features

- A Checklist button in the visual editor’s toolbar, beside Bulleted list and Numbered list, makes a list of tasks to tick, with Ctrl+Alt+9.
- Select text and type a bracket or quote to wrap it, in both editors. In the visual editor `*` makes it italic, twice bold, `` ` `` inline code, `~` strikethrough, and `[` twice a wikilink.
- Several cursors in Markdown mode, as in VS Code: Ctrl+Alt+Up or Down adds one (Shift+Alt+Up or Down on Linux), Alt+drag selects a column, Ctrl+click adds one, Ctrl+D selects the next match, and Escape goes back to one.
- An uploaded banner image can be up to three times taller and fade into the page, with Height and Fade under Focal point in the Banner picker.
- A page’s history says what a change made while reading did, such as “Ticked 3, unticked 1” or “Changed servings”, and folds a run of them into one row. It lists 20 versions at a time, with Show older versions for more.

#### Fixes

- In the visual editor, Enter after a ticked task starts an unticked one.

#### Maintenance

- Dependencies with published security advisories are updated, and the desktop app runs on Electron 44.10.1.

### Changes

#### App

- An uploaded banner image can be taller, up to three times the usual band, and fade into the page, with new Height and Fade sliders under Focal point in the Banner picker. Public pages show both. (#228)
- History says what changed in a version made by ticking tasks, or changing a value a block sets, while reading the page, such as "Ticked 3, unticked 1" or "Changed servings". A run of those versions by one person folds into one row, with a button to show the rest. History lists the newest 20 versions, with Show older versions for more. Such a version holds the payload extension `wikistow.change` (ADR 0008). (#234)
- Several cursors in Markdown mode, as in VS Code: Ctrl+Alt+Up or Down adds a cursor above or below (also Shift+Alt+Up or Down on Linux, where copying a line moves to Ctrl+Shift+Alt+Up or Down), Alt+drag selects a column, Ctrl+click adds a cursor, Ctrl+D adds the next match, and Escape goes back to one. Cmd for Ctrl on a Mac. (#229)
- In Markdown mode, typing a bracket, quote, `*`, `_` or `~` over selected text wraps it, as in VS Code, rather than replacing it. Typing `*` twice makes it bold. Brackets still don't close themselves as you type. (#232)
- Checklist in the visual editor's toolbar, next to Bulleted list and Numbered list, with Ctrl+Alt+9 (⌘⌥9 on a Mac). It makes a list of unticked tasks, turns a bulleted or numbered list into one, and takes items out of one. Bulleted list and Numbered list take the boxes off a checklist. (#230)
- Typing a bracket or quote over selected text in the visual editor wraps the text instead of replacing it. Typing `*` or `_` makes it italic, twice bold, `` ` `` makes it inline code, `~` strikethrough, and `[` twice a wikilink. (#233)
- In the visual editor, Enter after a ticked task makes an unticked one, as it does after an unticked task. Before, the new task was ticked too. (#235)

#### Development

- Dependencies with security advisories: undici 7.30.1, from 7.30.0, which Electron's downloader uses; `smtp-server` 3.21.3 and `mailparser` 3.14.1, from 3.19.16 and 3.9.36, in the e2e mail server, with nodemailer 10.3.1; and overrides giving `micromark-extension-math` KaTeX 0.18.10 and drizzle-kit's `@esbuild-kit` loader esbuild 0.25.12, the copies the rest of the tree has, since their own ranges stop at KaTeX 0.16 and esbuild 0.18. (#236)

#### Releases and packaging

- Electron 44.10.1, from 44.10.0. (#237)

## 0.20.0 - 2026-10-30

### Highlights

#### Features

- Move a page or folder into another space, or copy one anywhere you can make pages, this space included, with Move to… and Copy to… in its menus, where Move… was. Each page brings its current draft and published version, and links between the pages that go together keep working.
- Agents can copy pages and folders too, with `wikistow page copy` and `wikistow folder copy`. They copy only within what they were picked for, and never move.

### Changes

#### App

- Move… is now Move to…, beside a new Copy to…, in the page menu and the sidebar’s folder and page menus. Their dialog picks a space above the folder. A move within the space is the move it was. A copy, or an owner’s move into another space, first shows who can open it there, who loses access, pages that arrive unpublished because you can’t publish there, and links that won’t find their page; a move also lists the pages left linking to it and what it ends: public links, publications, shares and their members, agent picks and earlier versions. A move between spaces always asks, even with asking before moves turned off. The dialog shows how far it has got, can stop, and opens what it made. Editors who aren’t owners are told only owners move into another space, and offered a copy. A page published here from another page stops a copy until it is detached, and the dialog names it. (#221)

#### Server

- Copies and moves between spaces (ADR 0007). `POST /api/copies` opens a copy of a page or folder, with everything under it, as hidden nodes under a destination folder or the top of a space. `POST /api/copies/:copyId/records` takes each node's records, sealed again for the destination, in batches. `POST /api/copies/:copyId/finish` shows them, and for a move, deletes the source in the same transaction, if its pages and folders haven't changed since they were sealed. `DELETE /api/copies/:copyId` cancels. Moves are for people who own the source space; copies are for anyone who can edit it, agents included. A finished copy answers a repeated finish or cancel as the first did for a day, and one left unfinished is deleted a day after its last request. Hidden nodes are in no tree, read or search. The audit log records `node.moved-between-spaces` and `node.copied`. (#219)

#### CLI

- `wikistow page copy PAGE_ID` and `wikistow folder copy FOLDER_ID`, with `--space SPACE_ID`, `--folder FOLDER_ID` or both, copy a page, or a folder with everything in it, as new ones into a folder of any space the agent may make pages in, or the top of its share there. Each page brings its current draft and published version and their files. Pages arrive published only where the agent and its person may publish, and the output names the rest. It prints the new page's or folder's ID and space, and how many pages and folders were copied. An agent copies and never moves. With `--idempotency-key`, a retry finds the first run's copy once it finished, rather than making a second, and copies again if it was cancelled; one the server still holds open asks for a new key. Ctrl-C cancels a copy not yet finished. The skill says to copy only what the person asks for. (#223)

#### Development

- ADR 0007 (`docs/adr/0007-move-and-copy-between-spaces.md`) records how pages and folders move and copy between spaces: a copy seals each page's current draft and published version, and each folder's name and look, again as new hidden nodes at the destination, and a move between spaces is a copy that deletes its source when it finishes. Protocol section 10 gains *Copies, and moves between spaces*, and the spec's sharing rule, capability table and glossary (**Copy**) change with it. (#218)
- `copyOperations` in the client: `previewCopy` works out who gains and loses access, pages arriving unpublished, links that won't work and what a move ends, sealing nothing, and can take the IDs the copy makes; `makeCopy` seals each node again for the destination, rewrites link-table entries and `/s/…/p/…` and `/s/…/f/…` addresses between copied pages, sends in batches under the body and entry limits, waits out `Retry-After`, stops on a signal, reseals pages a move's finish names as changed, and throws `CopyKept` when it leaves a copy for its finish; `cancelCopy` cancels one. (#220)

## 0.19.0 - 2026-10-29

### Highlights

#### Features

- Tick a page’s task list while reading it, without opening the draft. A few seconds after the last tick, the page is published with them, all as one new version. Only people who can publish the page can tick it, and only while its draft has no unpublished changes and the page has no public link.
- Plugin blocks can change a page’s properties, and every `=key` showing them follows. A calculator’s Servings field can be tied to `servings`, in the visual editor and, for people who can publish the page, while reading it, published as ticks are.

### Changes

#### App

- A published page’s task checkboxes tick for an editor who can publish it. Ticks wait for a pause of about three seconds, at most fifteen, or for leaving the page, then go into the draft and are published together as one version. Each changes only the character in its box, found again by its text if the page changed meanwhile; one that no longer applies is left out, and the page says so. If the draft has unpublished changes, or the page has a public link (whose copy every publish ends), the boxes stay disabled, with a hint saying why, and a tick that meets either goes into the draft only. Readers’ boxes stay read-only. (#214)

#### Plugins

- A plugin block’s view gets the page’s properties, and `setProperty(key, value)`, which changes only that value in the frontmatter: as the person’s edit in the visual editor, and in the reader through the same queue as ticks, under the same rules, else null. An app plugin’s view is drawn again as the properties change, but not for its own change; a script’s form takes them in place, keeping the field being typed in. A script block’s number or text field can name a `property`: it shows the page’s value, and sets it once a valid value typed into it is committed, on blur or Enter, without writing its fence line. A field tied to a list shows it read-only. The calculator example gains a recipe block that scales an amount to the page’s servings. The plugin API stays version 1, and plugins built with this SDK still load in older apps. (#215)

## 0.18.1 - 2026-10-29

### Highlights

#### Fixes

- A space with a long list of pages no longer lets the whole window scroll past the bottom of the app. Only the page list scrolls.

### Changes

#### App

- A long page list scrolls in the sidebar alone. Before, the window could also scroll, past the bottom of the app, because the list didn't clip its rows' screen-reader text. (#210)

## 0.18.0 - 2026-10-28

### Highlights

#### Upgrade notes

- A page shared with a public link before this version shows its banner and its emoji, image or icon there once it’s published again. Until then, its public page shows the theme’s banner and no badge.

#### UI polish

- A page shared with a public link looks like it does in the app: its colours, light or dark as the reader’s system is, its font, and its banner and emoji, image or icon. Wide screens list its headings beside it.

### Changes

#### App

- A public page’s copy goes up with the page’s cover: its emoji, its icon from the set, its banner preset or image with its focal point, and its image, those images ahead of the body’s. (#205)

#### Server

- Public pages use the app’s light palette, and slate where the reader’s system is dark, Nunito, and the reader’s styles, with the page in a card under its cover and badge. Under the title they say when the copy went up and how long it takes to read, and from 960px wide they list the page’s h2 and h3 headings beside the card. Their policy allows fonts from the server, which the web build writes under `/fonts/`. Existing copies are rendered again when the server starts, and show the theme’s banner and no badge until the page is published again or **Update public page** is used. (#205)

#### Development

- The property tests wait out ProseMirror’s caret check after focusing the editor before they type, which fixes a flaky **Insert in page** test. (#206)
- The deep-folder timing test in `query.test.ts` takes the fastest of 15 rounds and allows 24 times as long for 8 times the folders, as the other timing tests do, which fixes a flaky failure on busy runners. (#207)

#### Releases and packaging

- Electron 44.10.0, from 44.9.3. (#208)

## 0.17.0 - 2026-10-25

### Highlights

#### Features

- A page’s properties show as rows above its body, each value as what it is: tags as pills, a checkbox, a date, a link. On a draft you edit them in place, and only the characters you change move in the frontmatter, so notes from Obsidian keep their comments and layout.
- Show a property’s value in the page with inline code: `=servings` for this page’s, or `=[[Garlic bread]].cook_time` for another page’s, which keeps working when that page is renamed.
- Search finds pages by their properties: type `tag:soup` or `status:"in progress"`, alone or with words, or click a tag in a page’s properties.
- List pages by their properties with a `wikistow-query` block: say where they are, which must hold, which values to show and how to sort them, and the page shows a table that keeps up as pages change.
- Open a folder to see its pages as a list or a table of their properties, and change a value right in its cell. Clicking a folder’s name in the sidebar now opens it, where it used to only open or close it in the tree; its arrow still does that.

#### Fixes

- Hints on links open above the link, where the pointer no longer covers them.
- A template with a very long run of spaces in a `{{variable}}` no longer holds up the template dialog.

#### Optimizations

- Search, query tables and folder tables take in a change by reading again only the pages it touched, rather than rebuilding the whole search index after every save.

#### Maintenance

- Nodemailer, which sends the server’s mail, is updated for three published advisories in how it reads addresses.

### Changes

#### App

- Search, query tables, folder tables and other pages' values keep up with a change by reading again only what it touched, rather than rebuilding the whole search index: your own saves go in as written without asking the server, a change someone else makes lists only its space and opens only the pages that changed, and the server's word of your own save changes nothing. A tab coming back into view updates the index once, rather than twice. The desktop app writes its kept index once your saves pause, rather than after each, and at once when anything leaves the index, as when access to a page is lost. (#199)
- In the visual editor, inline code on both sides of a link's edge, or of where bold, italic or strikethrough starts or ends, read as one reference, where the reader reads two. So `` [`=a `](https://example.com)`=servings` `` showed no value, and italicizing part of `` `=servings` `` kept its value. The editor now reads them as the reader does. (#201)
- The hints on a link's own text open above it, as a link's hint does, instead of below, where the pointer covered them: **No page has this title yet** in the visual editor, **Create this page** and **More than one page has this title** in the reader, the ambiguous-title hint on a wikilink inside a Markdown link in the visual editor, a property's page link that finds no page or several, a tag pill's **Search tag:…**, and a reference's (`=key`) wherever it's drawn on a link's text, a page link it shows included. The **?** and **✓** buttons that choose a page keep their hints below. (#201)
- Reading a template's `{{variables}}` takes time linear in its length. A long run of spaces after `{{name`, or a line of many `{{name|` that no `}}` closes, took time quadratic in it: a template with 64 KiB of spaces after `{{name` held up the template dialog for over a second when it was picked, and again when the page was made. The same variables are read as before. (#198)
- A property reference, a template variable or a search filter can name a key written with combining marks, such as `=मूल्य`, `{{ราคาที่ดี}}` or `मूल्य:40`, and a name with an accent typed apart from its letter finds the key typed with it, and the other way round. Both editors complete such names too. (#197)
- In the visual editor, the hint showing a wikilink's source opens above it, as a link's hint does, instead of below, where the pointer covered it. (#194)
- A fenced code block labelled `wikistow-query` lists pages as a table: `from` a folder or `#tag`, `where` conditions (`=`, `!=`, `<`, `<=`, `>`, `>=`, `has`; numbers and dates compare as such), `show` columns, `sort` a key or `title`, and `limit`. The table runs over your own search index, so it lists only pages you can open, and updates as they change. A block that doesn't read shows as code with a line saying why. The visual editor keeps the block as code and shows the table under it. Dataview blocks stay code. A public link's copy holds the table as it stood at publish, from published versions only, linking only pages with a public link of their own, and the public link dialog says the page lists other pages. (#193)
- A folder opens to its pages, as a list or a table of their properties: click its name in the sidebar, or **Open** in its menu, and its chevron still just opens or closes it there. The table's columns are the keys the pages use, which you can hide, and the list or table choice is kept per folder on this device. Readers see published values, and editors their drafts, labelled. Editors change a value in its cell, which saves that page's draft changing only that value; if someone saved the page since, the cell says so and nothing is overwritten. On phones the list comes first, and the table scrolls sideways. (#192)
- Clicking a tag in a page's properties opens search for that tag, on the published page and the draft, without leaving the page. On the draft, a tag's × still removes it. (#191)
- Search finds pages by their properties: `tag:soup` for a tag, and `key:value` for any property, quoted when the value has spaces (`status:"in progress"`), alone or with words. An address ending `#search=` and a query opens search with it. (#187)
- Inline code `=[[Garlic bread]].cook_time` shows another page's `cook_time`, from the version of that page you see, with a hint naming the property and the page. The link follows a rename like any wikilink, and a property whose value is one page link, such as `goes_with: "[[Tomato soup]]"`, now does too: the next save writes the new title in, changing only that value's characters. Anyone who can't open the page sees the reference as written, the same as for a page or key that doesn't exist. Both editors complete the page after `` `=[[ `` and its keys after the dot. A public link's copy writes in values from those pages' published versions only, and the public link dialog and the Publish confirmation say the page shows them. (#190)
- Inline code `=servings` in a page's body, or Dataview's `= this.servings`, shows the page's `servings` value, with a dotted underline and a hint naming the property: a list comma-separated, a date in your locale, a page link as a link. A name the page has no property for shows as written. The visual editor shows the value beside the code, and typing `` `= `` completes the page's keys in both editors. **Add property** suggests the keys that pages in the same folder use. A public link's copy has the values written in as plain text, its frontmatter still left out. (#188)
- Open search follows pages others change, and those changed on your other devices, without being closed and opened again. A save while the index rebuilds now waits for it, rather than starting it over. (#184)
- A page's properties show as rows between its status pills and its body, each key in sentence case and each value as what it reads as: a list as pills, a number, a checkbox, a date in your locale, a web address, a page link or text. Readers see six, then **Show N more**. On the draft, a value is edited in place, and each row's menu renames it, changes its type, removes it or puts a reference to it in the page; **Add property** adds one. Only the edited characters of the frontmatter change, so its comments, quoting and order stay as written. A value that can't be changed that way, or a block that doesn't read as properties, opens as text. (#185)

#### Desktop

- A link's hint, saying where it goes, shows above the link instead of below it, where the pointer covered it. Near the top of the window it still shows below. (#179)

#### Server

- Nodemailer 10.1.4, from 10.0.13, for outgoing mail. It fixes three published advisories in how it reads addresses, where a crafted address could add a recipient or send to a domain the header doesn't name. (#183)

#### CLI

- `wikistow search` takes the same filters as the app's search, `tag:soup` and `key:value`, and so do agents' and plugins' searches. (#187)
- `wikistow folder create --name NAME [--space SPACE_ID] [--parent FOLDER_ID]` makes a folder where the agent may edit, at the top of its share unless `--parent` names one, so an agent can rebuild a set of notes' folders before creating their pages. It takes `--idempotency-key` like the other changes, and the skill says to use it when moving notes in. (#171)

#### Development

- ADR 0006 (`docs/adr/0006-page-properties.md`) records page properties: how frontmatter is read and changed one value at a time, references to values in the page, tag and property search, query tables and the folder view. It amends ADR 0005, decision 1: a public link’s copy now holds the values its body shows. The spec, the protocol’s A12, `ui-design.md` and the glossary change with it. (#178)
- The client reads a page's frontmatter as typed properties, with the `yaml` package, and edits one value, key or property's lines without rewriting the rest of the block. The property rows, references to values, and property search will build on it. (#181)
- The search index keeps each page's properties beside its text, and lists pages by space, folder and tag, with the keys they use, for query tables, the folder view and references to other pages' values. The desktop app reads every page once more after updating. (#184)

## 0.16.1 - 2026-10-23

### Highlights

#### Maintenance

- Dependencies with published security advisories are updated: DOMPurify, which the editor uses, and the Vite+ toolchain that builds and tests WikiStow.

### Changes

#### App

- DOMPurify 3.4.17, from 3.4.16, in the editor. (#169)

#### Development

- Vite+ 1.3.0 and Vitest 5.0.5, from 1.0.0 and 5.0.1, with `@vitest/browser-playwright` to match. The Vite that Tailwind, TanStack Router and the React plugin load as a peer is 8.3.4, from 8.3.2, through a `vite@8` override, and a `playwright` override keeps Playwright on 1.63.0, the version in the browser tests' image. The rest of the lockfile is refreshed within its ranges. (#169)

## 0.16.0 - 2026-10-23

### Highlights

#### Features

- You can delete a space you own, from its menu. The app says who loses access and asks you to type the space’s name first. Your home space stays.
- You can share a published page with anyone through a public link, even people without an account. Right-click the page and choose **Share public link…**.

### Changes

#### App

- **Delete space…** in a space's menu deletes it for everyone, with every page, folder, attachment and version in it. It names the co-owners, people and groups who lose access, offers leaving or a transfer instead, and asks for the space's name. It isn't offered for your home space. Anyone viewing a space that's gone, or no longer shared with them, goes to their home space. (#158)
- **Share public link…**, in a page's right-click and ⋯ menus for people who can publish it, gives a published page a link anyone can open. Before the first link, the dialog says anyone with it can read the page and the server keeps a readable copy until the link is turned off. With a link on it has **Copy link** and **Turn off the link**, and **Update public page** when the public page is out of date. **Publish** on a page with a link asks first, then updates the public page. A globe marks pages with a link in the sidebar and on the page. (#164)

#### Server

- Streams (`POST /api/ai/stream` and `GET /api/me/tree-changes`) send the renewed session cookie when they're the request that renews a session. (#155)
- `POST /api/spaces/:spaceId/delete {permissionVersion}` deletes a space and everything in it, for its owners. It refuses a space that is any owner's home space (`home-space`), and a delete sent before access last changed (`permission-version`), so the owner was shown everyone who loses access. It ends the space's publications into other spaces as deleting a page does, removes its attachment files, and drops it from everyone's saved space order. The audit log records `space.deleted` with counts only. (#158)
- Public links (ADR 0005). `POST` and `DELETE /api/pages/:pageId/public-link` turn a page's link on and off, and `GET /api/spaces/:spaceId/public-links` lists a space's links. A copy of the published version is staged (`POST /api/pages/:pageId/public-copies`), gets its files (`PUT /api/public-copies/:copyId/files/:attachmentId`) and goes live (`POST /api/public-copies/:copyId/live`). People only, never agents. The server renders it in a worker with the app's reader rules and serves it at `/p/<id>` with no script, its own policy and `noindex`. Turning the link off, unpublishing, deleting the page, a folder above it or its space, and publishing again delete the copy in the same transaction. `backup.sh` leaves the copies out. (#161)
- A public link ends, with every copy of its page, in the same request that takes its sharer's publish rights away: a move, a removal from the share, a group or the owners, losing publish rights, or suspension. A copy goes the same way when its uploader loses the rights, and someone else's link stays on. (#163)
- `GET /api/me/tree-changes` now tells someone given access to a space and shut out again within a few seconds, so their app drops the space at once. Before, it kept the space until the window was next focused. (#166)
- Ending lapsed public links checks each person's publish rights once, not once per page, so saves in a space with many public links no longer wait as long behind a change of access. Adding someone to a group and giving waiting access skip the check, since they only give rights. (#167)

#### Development

- ADR 0005 (`docs/adr/0005-public-links.md`) records how public links for pages work, and the spec's plaintext rule now allows their one exception: the published version of a page with a public link, stored readable only while the link is on. The protocol gains accepted risk A12. (#159)
- The reader's Markdown rules (alerts, heading ids, highlighting, wikilinks and `pageHtml`'s sanitizing) move from `packages/ui` to `@wikistow/client/reader`, so the server can use them too. The app reads pages as before. (#160)
- Q12 in the protocol's open questions records that a deleted space's ID can be used for a new space, and what former members' apps then accept there. (#165)
- `AGENTS.md` tells coding agents how to see a release through: wait for CI on the merged version change, then check it before tagging. (#152)

#### Releases and packaging

- Electron 44.9.3, from 44.9.2. (#168)

## 0.15.0 - 2026-10-20

### Highlights

#### Features

- Pages can start from a template. Put a page in a folder named Templates, then pick **New page from template…** beside New page. It asks for each `{{variable}}` in it and fills in the title, your name, the date and the time.
- The sidebar keeps up on its own. Pages and folders an agent makes, moves, renames or deletes show up within a second or two with no refresh, as do changes from your other devices and from people you share a space with.

### Changes

#### App

- Pages can start from templates: any page in a folder named Templates. **New page from template…** (beside New page, and in a folder's menu) asks for each `{{variable}}` in it, fills in `{{title}}`, `{{me}}`, `{{date}}` and `{{time}}`, and copies its properties, cover, attachments and links. (#147)
- The sidebar shows pages and folders as they change elsewhere, within a second or two and with no refresh: what an agent makes, moves, renames or deletes, edits from your other devices, and changes by people you share a space with. The page you’re on stays put. (#150)

#### Server

- `GET /api/me/tree-changes` streams to a signed-in person, as JSON lines, the spaces they see whose tree changed, never what changed. A database trigger names each space, and the server keeps one more database connection open to hear it, named `wikistow-tree-changes`. (#150)

#### Releases and packaging

- Electron 44.9.2, from 44.9.0. (#151)

## 0.14.0 - 2026-10-19

### Highlights

#### Features

- Moving a page or folder can skip its confirmation step. Tick **Don’t ask again** on it, and from then on a drop in the sidebar moves at once and Move… moves as soon as you pick a place. The choice is kept per browser or computer; **Ask before moving** in Settings → Pages turns the step back on.

#### Fixes

- Chrome, Edge and other Chromium browsers on a Mac use Cmd+K for search, as Safari and Firefox already did.
- A link with a title no longer shows the browser’s own tooltip in the visual editor. The title stays in the page and in what you copy.
- On Windows, the command-line client’s messages show paths with single backslashes, not doubled ones.

#### UI polish

- The web app has its own icon in browser tabs and on iPhone and iPad home screens.
- The Agents page’s description takes the page’s width, with its buttons in a row below.

### Changes

#### App

- The web app has a favicon, the desktop app's icon as an SVG, and a 180 px `apple-touch-icon.png` for iPhone and iPad home screens. (#137)
- Chrome, Edge and other Chromium browsers on a Mac use Cmd+K for search, and the visual editor's toolbar names Cmd shortcuts there, as Safari and Firefox already did. (#140)
- The Agents page's description takes the page's width, with its buttons in a row below. (#140)
- A link with a title no longer shows the browser’s own tooltip in the visual editor, beside the desktop app’s hint. The title stays in the page and in what you copy. (#142)
- Moving a page or folder can skip its confirmation: **Don’t ask again** on that step turns it off on this browser or computer, and Settings → Pages → Ask before moving turns it back on. A drop in the sidebar then moves at once, and Move… moves once a place is picked. (#143)

#### CLI

- Messages print paths as they are, so on Windows they show `C:\Users\me\AppData\Roaming\wikistow`, not every backslash doubled. Paths and other text the user gave the CLI are no longer escaped; server text, decrypted content and system errors still are, and `--json` is unchanged. (#141)

## 0.13.0 - 2026-10-19

### Highlights

#### Features

- The browser can remember your vault unlock, so new tabs and later visits open without the passphrase. It’s off until you turn on **Remember on this browser** on the unlock page or **Remember unlock** in Settings → Security; locking, signing out or changing your passphrase forgets it.
- Code blocks have a copy button that copies the code as written, without its language label.
- The command-line client is one file for Linux, macOS and Windows, with nothing else to install. Install or update it with `curl -fsSL https://github.com/skint007/wikistow/releases/latest/download/install.sh | sh`, or on Windows with `install.ps1`.
- In the desktop app, hovering a link shows where it goes: its address, or the page’s name for a link to another page.
- On a Mac or Windows PC, an AI tool can run the command-line client without a passphrase: `wikistow agent enroll --secret-store` keeps its unlock in the Keychain or in Credential Manager, as it does in the desktop keyring on Linux.
- The Agents page has a setup guide for command-line agents: install the CLI, enroll it and hand it to your AI tool, in three steps for Linux, macOS and Windows, with this server’s address in the enroll command.

#### UI polish

- Hover hints match your theme in light, dark and plugin themes, and so do checkboxes, radio buttons and sliders.
- Password managers are asked to leave fields that aren’t sign-in details alone, such as folder and space names, search and page titles. Bitwarden only does so once you turn on its “Allow websites to exclude fields to autofill” setting.

#### Upgrade notes

- If you run the CLI from the release’s `wikistow-cli` archive, it no longer has the `wikistow` launcher: install the binary with the install script, or run `node wikistow.mjs`. `wikistow-cli-bin` on the AUR updates by itself and no longer needs `nodejs`.

### Changes

#### App

- Code blocks in the reader have a copy button at the end of their language line. It copies the code as written, without the label, and shows a check for a moment. Blocks a plugin draws and the visual editor’s code blocks have none. (#123)
- The browser can remember the vault unlock, off by default: **Remember on this browser** on the unlock page, or **Remember unlock** in Settings → Security. Later visits and new tabs then open the vault without the passphrase, from a copy of the vault key sealed in `localStorage` (`wikistow.vault`) under the tab unlock's wrapping key. Locking, signing out or a passphrase change made anywhere forgets it. (#124)
- Fields that aren’t credentials, such as folder and space names, renames, search, page titles and the people picker, tell browsers and password managers to leave them alone: `autocomplete="off"` plus the 1Password, LastPass, Bitwarden and Dashlane ignore hints. `Input` adds them unless the field is a password or has a real `autocomplete`, so sign-in, account, passphrase and two-factor fields are unchanged. The admin SMTP password and AI API key get the hints too. Bitwarden reads its hint only when its user turns on “Allow websites to exclude fields to autofill”. (#125)
- Hover hints are themed tooltips in the popover colours, in place of the browser's own `title` tooltips. Any element gets one with a `data-hint` attribute, shown by one `HintLayer` at the app root; the visual editor toolbar's dark tooltips use it too. Checkboxes, radio buttons and sliders (the publish dialog's attachments, the invitation role, the banner's focal point, task lists) are drawn in the theme's colours. (#131)
- In the desktop app, which has no status bar, a link's hint says where it goes: the address of a link in the reader or the visual editor, or of What’s new's release link and the update link, cut short past 200 characters and wrapping after a slash; a wikilink in the reader gives the page's name (and heading). Footnotes and other `#` links in the page, and attachments, get none. A browser shows its own status bar, so it gets no hint. (#133)
- The Agents page links to the new setup guide (`/agents/guide`) from its header, its empty state, which no longer shows the enroll command, and the Add an agent dialog. The guide opens on the browser’s own system. Its steps are Markdown shipped with the app, shown through the page reader. (#128)

#### CLI

- The CLI runs natively on Windows. It keeps its files in `%APPDATA%\wikistow`, where the user profile's permissions keep other users out, so it checks no Unix owners or modes there. On Windows, `--passphrase-fd` takes only `0` (standard input), and messages print as UTF-8. (#130)
- `--secret-store` and `wikistow agent secret-store enable` work on macOS and Windows too, so an AI tool can run the CLI there without a passphrase. macOS keeps the unlock secret in the login Keychain through `/usr/bin/security`; Windows keeps it in Credential Manager, under Web Credentials (`wikistow`), through Windows PowerShell. Over SSH a Mac's login keychain is locked, so the CLI says to run it from the desktop or unlock it with `security unlock-keychain`. `agent status` names the store, in `secretStore.store` with `--json`. `--secret-tool` is only for Linux. (#134)
- `wikistow agent enroll` exits once it's done. On every system, it used to keep running after a successful enroll until Ctrl+C. `--passphrase-fd 0` is refused with `--file -` or `agent enroll`, which read standard input too. (#130)

#### Releases and packaging

- Each release has the CLI as one binary per system, built by Bun 1.4.3 from the tested bundle: `wikistow-linux-x64`, `wikistow-linux-arm64`, `wikistow-darwin-arm64`, `wikistow-darwin-x64` and `wikistow-windows-x64.exe`, beside `install.sh`, `install.ps1` and `LICENSE`, all in `SHA256SUMS`. The release checks the Linux x64 binary. `wikistow-cli-<version>.tar.gz` stays, for Node.js, without its `wikistow` launcher. (#126)
- `wikistow-cli-bin` on the AUR installs the binary, for x86_64 and aarch64, and no longer needs `nodejs`. (#126)

## 0.12.0 - 2026-10-18

### Highlights

#### Features

- Folders, spaces and pages can show an icon. The picker’s new Icons tab searches every Lucide icon by name, drawn in the text colour.
- Avatars can be up to 2.5 MB, up from 2 MB.
- `wikistow skill` prints a skill you can save for an agent, so it knows how to use the CLI: it leaves changes as drafts unless you ask, and puts new pages in your Personal space.

#### UI polish

- On this page marks the section you’re reading with a tint only, without the bar at its left.
- Rename… is gone from the person menus in the Share dialog, Members and owners and a group’s members. A contact keeps the name they had when you first shared with them.

### Changes

#### App

- On this page marks the section being read with the tint only, without the bar at its left. (#107)
- Avatars can be up to 2.5 MiB, up from 2 MiB. Migration 0033 re-adds the `avatars_size` check at the new size. (#108)
- **Rename…** for contacts is gone from the person menus in the Share dialog, Members and owners and a group's members, with `RenameContact` and `sharingOperations.renameContact`. A contact keeps the name saved when they were pinned. The `relabel` contacts change stays last-write-wins. (#110)
- The emoji picker has an **Icons** tab for folders, spaces and pages: any Lucide icon, found by name and drawn in the text colour. Folders and spaces store it as `wikistow.symbol` in their metadata, pages as `symbol` in `wikistow.cover`, with the emoji kept beside it for older apps and the CLI. The icon set loads as one chunk the first time it’s needed. (#112)

#### CLI

- `wikistow skill` prints a skill that teaches an agent to use the CLI: it leaves changes as drafts unless its person asks for them published, and puts new pages in the person’s Personal space. (#109)

## 0.11.0 - 2026-10-18

### Highlights

#### Upgrade notes

- No two people on a server can share a name now. The upgrade renames later accounts that share one to “Name (2)”, “Name (3)”, oldest first.
- The `bootstrap-admin` command is gone. A new server asks for its administrator the first time you open it. A server upgraded partway through the old setup, with an account but no administrator, needs to start again on an empty database.
- Everyone with a vault can now see the name and email of everyone else on the server, to pick them when sharing. This is a deliberate choice for servers where people know each other.
- Administration → Registration is now Administration → Settings. Plugins moved from Settings to Settings → Plugins.

#### Features

- A new server asks for its administrator the first time you open it. That account signs in straight away, before mail is set up.
- When you share, add a group member or add an owner, you can pick the person from a list of people on the server, filtered by name or email, instead of typing their whole email.
- Drag your spaces into the order you want in the rail, or use Move up and Move down in a space’s right-click menu. Your home space stays first, and the order follows you to every device.
- Administrators can set up mail in Administration → Settings, and send a test email before saving. The server now starts without mail, and `SMTP_URL` and `SMTP_FROM` are optional; when set, they still win.
- Administrators can connect an AI provider in Administration → Settings and pick the model from the provider’s own list, searchable even when it has hundreds. Each `AI_*` variable is now optional and still wins when set.
- You can change your name in Settings → Account. No two people on a server can have the same name, ignoring case and spacing.
- Owners can rename a contact with Rename… in the person’s menu in the Share dialog, Members and owners, and a group’s members. When that person changed their name on the server, the new one shows beside the field.

#### UI polish

- Settings is grouped into Account, Security, Appearance, Plugins and AI assistant, with a list to jump between them. Forms such as Email, Password and Two-factor sign-in open when you choose Change or Manage, and Desktop apps opens with Review.
- Settings → Plugins has Installed and Library tabs and a search. A plugin’s own settings open from its row there.

### Changes

#### App

- People can reorder their spaces in the rail: drag any tile but the home space, or use Move up and Move down in a tile’s right-click menu. The order is kept with the account (`space_order` on `users`, `GET`/`PUT /api/me/space-order`) and `GET /api/spaces` comes back in it, home space first, in its released shape. Phones show the order in the drawer. (#97)
- Administration’s Registration tab is now **Settings**, with a **Mail** card: server, port, security, username, a write-only password, From, **Save** and **Send test email**, which says why a test failed. (#99)
- Administration → Settings has an **AI assistant** card: API style, base URL, a write-only key, the model, the longest reply and requests a minute per person, with **Save** and **Check connection**. The model field lists the provider’s models when clicked into, searchable by ID and name with a count, drawing the first 100 matches, with arrow keys, Enter and Escape and **Refresh**; any name can still be typed (`components/ui/combobox.tsx`). People’s AI failure messages no longer name environment variables. (#100)
- The first share, **Add someone**, **Add member** and adding or handing over an owner list the people on the server to pick from, filtered by name or email. Pinned people show by their label with **Key changed**, others by the server’s name and email marked new. People who can’t be chosen, and accounts without a vault yet, are greyed out with the reason. Picking a row runs the same key checks as typing that email, which still works. (#98)
- Settings → Account has a **Name** row first, with **Change name**. Person menus in the Share dialog's access list (owners too), Members and owners, and a group's members have **Rename…**, which changes the contact's label name, keeping its email, and shows the server's name in quotes as a hint when it differs, never filled in. An empty name on the setup and invite forms says "Enter your name". A label rename now applies last-write-wins, as protocol section 8.6 says. (#103)
- Settings is one page of five groups (Account, Security, Appearance, Plugins, AI assistant) of compact rows, each with its state and one action, and an "On this page" list that follows the scroll. Email, Password and Two-factor sign-in open their forms on demand, Desktop apps opens **Review**, and settings kept on one device have a "This browser" or "This computer" pill. Plugins moved to a page of their own, `/settings/plugins`, with Installed and Library tabs and a search; a plugin's own settings sections open from its row there. (#101)

#### Server

- The first account on a new server becomes its administrator. While the server has no accounts, sign-in and `/` open **Set up WikiStow**, `GET /api/installation` reports `setup: true`, and `POST /api/setup` creates the account under the admin lock, with its address counted as verified. It refuses once any account exists. The `bootstrap-admin` command, `admin.mjs` and the `bootstrap` invitation kind are gone, and open bootstrap links are withdrawn. A server upgraded before its `bootstrap-admin` setup finished has an account but no administrator, so start it again on an empty database. (#96)
- `GET /api/people` lists everyone the exact-email lookup could find, for people with a vault and rate-limited like it, and by name and email the confirmed accounts without a vault yet. Every person with a vault can now see who else is on the server, a deliberate choice recorded in protocol section 7.3. (#98)
- Mail can be set on the admin page as well as by `SMTP_URL` and `SMTP_FROM`, which are now optional and win over it. The settings live on the `settings` row, with the password sealed under a key derived from `BETTER_AUTH_SECRET`, so it reads as unset under another secret. `GET`/`PUT /api/admin/settings/mail` and `POST /api/admin/settings/mail/test` are new, and saves apply without a restart. With no mail set up, everything that would send mail answers `mail-off`. (#99)
- Account names are unique, case ignored, and stored trimmed with inner whitespace collapsed (`users_name_unique` on `lower(name)`; accounts not finished yet keep the empty name and are left out). Invitations, setup links, first-run setup and the new `PUT /api/me/name` answer `name-taken` (409) for a name in use. The migration first gives later accounts that already share a name a " (2)", " (3)" suffix, oldest first. (#103)
- The AI provider can be set on the admin page as well as by the `AI_*` variables, each now optional and winning over its field; a partial environment no longer stops the server. The AI routes read the provider and its rate limit on each request, so a save applies without a restart, and `GET /api/ai` keeps its shape. The key is sealed like the SMTP password. `GET`/`PUT /api/admin/settings/ai`, `POST /api/admin/ai/models` (OpenAI and Anthropic lists, paged, up to 2,000 in 10 seconds, with the saved key when none is typed) and `POST /api/admin/ai/check` are new. (#100)

## 0.10.0 - 2026-10-18

### Highlights

#### Features

- You can rename a folder with Rename… in its menu. Its emoji, colour, image and contents stay as they are.
- Owners can change a space’s name, emoji and image with Name and look… in the space menu. The rail and the sidebar show the image, else the emoji, else the initials.
- Right-click a folder or page in the sidebar, or press the menu key or Shift+F10 on it, to open its menu. Folders show their ⋯ items, and pages show Open and what you can do with them.

#### UI polish

- New space takes names up to 200 characters, like folders.
- Publish to another space… now says “Copies the draft as it is now” or “Copies this published version”.

### Changes

#### App

- **Rename…** in a folder’s menu, for editors, changes only its name through `spaceOperations.updateMetadata`, so its emoji, colour and image stay. (#85)
- **Name and look…** in the space menu, for owners, changes a space’s name and its emoji or image, kept as `wikistow.icon` as for folders. The rail and the sidebar header show the image, else the emoji, else the initials. (#86)
- Right-clicking a folder or page in the sidebar, or the menu key or Shift+F10 on a focused row, opens its menu at the pointer: a folder’s ⋯ items, built from the same list, and for a page Open plus what its Page actions menu offers that person, loaded as the menu opens. The desktop app shows it in place of the native menu on these rows only. The delete page dialog moved to `page/delete-dialog.tsx`, and Publish to another space… now says “Copies the draft as it is now” or “Copies this published version”. (#87)

## 0.9.0 - 2026-10-17

### Highlights

#### Upgrade notes

- The desktop app has no menu bar now. Its items are in the ⋯ Window menu at the top right, and their keys still work.
- On generic invitations, New link is now Copy link.

#### Features

- You can change your email address in Settings → Email. A link goes to the new address, and nothing changes until you open it. People you share with keep seeing your old address in their contacts, and your authenticator app keeps its old name. Both keep working.
- Copy link on a pending invitation, email ones too, makes a new link and copies it without sending an email. The link sent or copied earlier stops working, and it asks first.
- The sidebar remembers which folders you opened, on each device, through reloads and restarts.
- On this page marks the section you’re reading as you scroll.
- The desktop app opens at the size and place you left it, and maximized if it was.
- The desktop window has WikiStow’s own titlebar instead of the system’s title bar and menu bar. App plugins can add a button to it.

### Changes

#### App

- Pending invitations each have Copy link, email invitations too. It asks first, then makes a new link, copies it and sends no email. The link sent or copied earlier stops working. If the clipboard refuses, the link stays shown to copy by hand. Generic invitations' New link is folded into it. (#75)
- Settings has an Email section for changing the account’s address. It asks you to confirm it’s you, then mails a link to the new address. Nothing changes until that link is opened (`/confirm-email`), and then the old address gets a notice. (#76)
- The sidebar remembers which folders are open, on the device, per server, account and space, through reloads, space changes and app restarts. Filtering still opens every folder with a match until the filter is cleared. (#78)
- On this page marks the section you’re reading, as you scroll and after following a link to a heading, with a bar at its left and `aria-current`. Beside the page, a long list scrolls to keep the mark in view. (#79)

#### Desktop

- The desktop app opens its window at the size and place it was last left, fitted to the screen, and maximized if it was. They're kept in `window.json` in the app's `userData`, for the device rather than an account. (#77)
- The desktop window has WikiStow’s own titlebar in place of the system title bar and the menu bar. Drag it to move the window and double-click it to maximize. **Window menu** (⋯) has Reload, the zoom items, Full screen and Developer tools, whose keys still work, and Ctrl+W closes. Reloading with changes not saved yet now asks first, and if the window’s page stops, the app asks whether to reload or close. (#80)
- App plugins can add a small button to the desktop titlebar with the `app.titlebar` region. The reading room example has one. (#80)

#### Server

- `POST /api/admin/invitations/:id/link` replaces an invitation's token and expiry and returns the link without mailing it. The `invitation.resent` audit event now records `mailed`. (#75)

#### Releases and packaging

- Electron 44.9.0, from 44.8.0. (#81)

## 0.8.0 - 2026-10-16

### Highlights

#### Upgrade notes

- Apps from before this release see only Shared plugins in the library, and keep the plugins they already installed. Update the app on each device to see your Only me plugins and to use plugin drafts.
- The workshop’s Install and Share to library… are gone. Use Publish… instead, which installs the plugin on all your devices.

#### Features

- The plugin workshop now works in the browser and on phones as well as the desktop app. Plugin drafts are saved on your server as the assistant writes them, so you can carry on from another device. You can keep 10, and the workshop asks before a new one deletes the oldest. The first build on each device downloads a 14 MB build tool, kept for later builds.
- Publish… in the workshop puts the version you’re previewing in the library, Shared or Only me, and installs it on all your devices.
- A library plugin can be Shared or Only me. Only me hides it from everyone else, but people who already installed it keep it and its updates.
- Change with the assistant, on a library plugin in Settings → Plugins, opens the workshop on its source. Someone else’s plugin becomes a copy under a new ID of your own.
- Upload project folder…, on the workshop page on a computer, turns a plugin project built with the SDK into a draft.
- Uploading a plugin now installs it for you on all your devices. Upload plugin folder… asks once before it uploads, instead of uploading as soon as you pick the folder.

### Changes

#### App

- A library plugin is Shared or Only me, chosen by its owner when they upload it or from its row in Settings → Plugins. Only me hides it from other people's listing, except for anyone who already installed it, who keeps it and its updates. Each listing sends the hashes the person approved (`have`); the desktop app's own listing does too. (#65)
- The plugin workshop works on plugin drafts saved on your server, so you can carry on from another device, and opens in a computer's browser as well as the desktop app. Its page lists your drafts, with Open, Delete and New plugin, and asks before a new one deletes the oldest of 10. Plugins build in the page, so the first build on a device downloads esbuild's WebAssembly (14 MB), cached after. The workshop's Install and Share to library go, replaced by Publish (#67). (#66)
- The plugin workshop works on phones too: one column, with the conversation in a sheet whose Open the preview closes it. Publish… uploads the version in the preview to the library, Shared or Only me, and installs it for you on all your devices, from any device. The draft stays, for the next version. (#67)
- Change with the assistant, on a library plugin in Settings → Plugins, makes a plugin draft of its newest version's source and opens the workshop on it. Someone else's plugin becomes a copy under a new ID of your own, and the workshop says so. Upload project folder…, on the workshop page on a computer, makes a draft from a project built with the SDK. Settings → Plugins in the browser now links to the workshop. (#67)
- Uploading a plugin installs it for you on all your devices. Every way of uploading (Upload plugin folder…, and Share to library… on the desktop) asks once first, showing what the approval dialog shows, with Shared or Only me. Settings' folder upload used to upload as soon as the folder was chosen. (#65)

#### Desktop

- The desktop's main process no longer keeps workshop workspaces or builds plugins: it serves the builds the page hands it for the preview and exports one to a folder, `<id>-<first 8 of its hash>`. `esbuild-wasm` moves to the web build. (#66)

#### Server

- Plugin drafts on the server (ADR 0004): `pluginDraftRoutes` list, make, read, change, delete and build a person's drafts, people only. A draft starts empty, from files, or from a library version's `source/`, and a version of someone else's plugin gets a new ID (`<id>-copy`, `-copy-2` and on). At most 10 per account, and within the workshop's limits, which move into `packages/contracts`. The library's file route serves a draft's build to its owner under `/plugins/<id>/draft-<hash>/`. Drafts live in Postgres, so backups take them with no script change (migration `0026_plugin_drafts`). They don't count against storage quotas: at most about 140 MB per account. The library upload's checks are now `checkUpload`, which draft builds share. (#64)
- `plugins.visibility` (migration 0027), `PUT /api/plugins/:pluginId/visibility` for the owner, `GET /api/plugins/private` for the owner's Only me IDs, `visibility` on uploads, and `have` on `GET /api/plugins`. The listing's response doesn't change, so older apps keep working and see Shared plugins only. (#65)

#### Development

- ADR 0004 (`docs/adr/0004-plugin-drafts.md`) records private plugins, plugin drafts on the server and the plugin workshop in the browser and on phones, amending ADR 0002. (#63)

## 0.7.0 - 2026-10-16

### Highlights

#### Upgrade notes

- Apps from before this release show a folder’s or page’s emoji instead of its image, and list a page’s image among its attachments. Update the app on each device to see and change images.

#### Features

- A folder can show your own picture, logo or drawing instead of an emoji. In New folder or Emoji and colour…, open the emoji tile and choose Image. It’s resized and encrypted on your device.
- A page can show an image instead of an emoji too. While editing, click the emoji badge (or Add emoji) and choose Image. It shows on the page and in the sidebar, and readers see it once you publish.

### Changes

#### App

- Folder images: the emoji picker (`EmojiPopover`) has an Image tab when given `image`. A folder's image is stored in its encrypted metadata as the `wikistow.icon` extension (`folderIconOf`, `folderIconChange`), resized in the browser to fit 144 px and at most 16 KB as WebP, or PNG or JPEG where the browser can't write WebP (`iconImage`). SVG is drawn as pixels and never stored. `createFolder` takes an optional `icon`. The sidebar shows the image through `IconImage`, which falls back to the emoji. No server change. ADR 0003. (#59)
- Page images: `wikistow.cover` gains `icon: {attachmentId}`, one of the page's attachments resized like a folder image (`coverOf`, `reviseCover`). The cover editor uploads it from the picker's Image tab (`uploadIcon`), the badge and the sidebar's page rows show it, and the draft's attachment list leaves it out. `PageLabel` carries the icon's attachment and audience (`pageIconOf`). A copy into another space without the icon's attachment leaves the icon out (`coverLeftBehind`, replacing `bannerLeftBehind`). Decrypted attachment URLs are now kept until the vault locks rather than decrypted again after five minutes. No server change. ADR 0003 is built. (#61)

#### Development

- ADR 0003 (`docs/adr/0003-image-icons.md`) records where folder and page images live, their limits and the fallback. (#57)

## 0.6.0 - 2026-10-16

### Highlights

#### Features

- Folders can have their own emoji and colour. Choose them in New folder, or later with Emoji and colour… in the folder’s menu.
- In the desktop app, right-clicking a misspelt word offers suggestions and Add to dictionary. Right-clicking in a text field offers Cut, Copy, Paste and Select All, and on selected text, Copy.
- What’s new, in the account menu, lists every release with its highlights.
- Each release has the command-line client, `wikistow`, as an archive that runs on Node.js 26 or newer. On Arch, install it from the AUR as `wikistow-cli-bin`.

#### Fixes

- When a draft can’t be saved because the app refused something the server sent, such as an older folder key, the editor now says why. It no longer offers Try again when trying again can’t help.

### Changes

#### App

- The draft editor names the reason for a refused save that the app knows, after "Your last changes could not be saved.", and leaves out Try again for crypto stops a retry can't clear, such as `key-version`. The crypto stop messages that fit any write moved from `sharing/messages.ts` to `stopMessage` in `errors.ts`. The share dialog's wording is unchanged. (#51)
- Folder emoji and colour: New folder has the fields, and the folder menu's **Emoji and colour…** changes them through `spaceOperations.updateMetadata`. `createFolder` takes an optional look; the default is still ⭐ on blue. The page cover's emoji picker became `EmojiPopover`, which takes any trigger. (#55)
- **What's new** in the account menu opens `/whats-new`, the release highlights from this file, newest first. (#58)

#### Desktop

- The app window has a context menu: spelling suggestions (`replaceMisspelling`), **Add to dictionary**, and Cut, Copy, Paste and Select All from the click's edit flags. Only the top frame gets it, not plugin frames. Spellcheck keeps the system locale. (#54)

#### Releases and packaging

- Each release has `wikistow-cli-<version>.tar.gz`, with `wikistow.mjs`, a `wikistow` launcher and the licence, listed in `SHA256SUMS`. The release checks it runs outside the workspace before publishing. (#53)
- New AUR package `wikistow-cli-bin`, published beside `wikistow-desktop-bin` for each stable release. A hand-run of the AUR workflow takes a `package` input: `both`, `wikistow-desktop-bin` or `wikistow-cli-bin`. (#53)
- The release job that publishes the GitHub Release is now `github-release`. It was `desktop`. (#53)
- GitHub Release notes come from this file (`node scripts/changelog.ts notes <tag>`), not from a list of pull requests. CI's `check` job checks every entry and that the newest is the version in `package.json`. The release's `verify` job also checks every tag has a dated entry, and publishing fails without one. (#58)

## 0.5.0 - 2026-10-16

### Highlights

#### Upgrade notes

- Update WikiStow on every device. Apps from 0.4.0 can’t add a co-owner in a space that has groups, and a 0.4.0 desktop app can wrongly say at unlock that an agent didn’t get the newest keys.
- If you build plugins, build them again with the 0.5.0 plugin SDK. Scripts built with an older one read an empty plugin ID.

#### Features

- Groups: owners can make groups of people in a space, then share folders with a group. Each person gets the higher of their own access and their groups’. Owners find Groups in the space menu, and in Members and owners.
- Owners can add agents to groups too. The agent’s person confirms it on the Agents page, under Through groups.
- After someone’s key changes, Share again is now Give access. It also covers the folders they reach through groups.
- Plugins now run in the browser and on phones too, from the server’s plugin library. Upload a built plugin folder in Settings → Plugins in the browser, or use Share to library… in the desktop app. Install plugins from the library on any device. The ones you approve follow your account.
- If the server is restored from an older backup, the app tells you once, with the date of the backup. The command-line client says so too, and carries on instead of refusing the server.
- With the system keyring, the desktop app keeps its search index between launches, encrypted, and only reads the pages that changed since.

#### Fixes

- With the system keyring, the desktop app remembers the newest keys and contacts it has seen between launches, so a server offering older ones is still noticed after a restart.

### Changes

#### Groups

- Design: Milestone 5 in `wikistow.md`. (#29)
- Server and protocol: `groups`, `group_members` and `share_groups` (migration `0024_groups`), effective access as the higher of a direct grant and group access, owner-only group routes, the waiting list and **Give access**, and protocol sections 7.8 and 7.9. Group names are owner-only encrypted records. `listShares` is unchanged for released apps. (#39)
- Client operations: `groupOperations`, with every change planned as a `GroupChange` for the owner to confirm, and `shareAccess` for each person's access and where it comes from. (#40)
- Interface: the Groups page and a group's page, and groups in the share dialog. **Waiting for you** also lists people waiting for keys, with **Give access**, which replaces **Share again** after a key change. (#44)
- Agents in groups: an owner adds an agent (`POST /api/groups/:groupId/agents`), and its person sees it (`GET /api/me/agents/groups`) and confirms or leaves on the Agents page. `agentGrantsOf` is the one read of an agent's access. Migration `0025`. (#45)

#### Plugins

- Design: ADR 0002, a plugin library on the server and plugins in the browser. (#32)
- The server's plugin library: upload, list and remove routes, files served from `/plugins/<id>/<hash>/<path>`, and `plugins/` in backups (migration `0023_plugin_library`). An ID stays with its first uploader. (#38)
- Approvals live in the account's private contacts record (`wikistow.plugins`), merged per plugin, with `pluginOperations`. (#36)
- Plugin scripts run in `data:` module workers inside a sandboxed frame, `plugin-host.html`. The app's CSP gains `frame-src 'self'`. Plugins built with an SDK from before this read `host.pluginId` as empty until rebuilt. (#37)
- Plugins in the browser: the library in Settings → Plugins, per-tab safe mode (`?safe-mode`, **Open without plugins**, or Ctrl+Shift+Alt+P), and plugins unloaded at lock. (#41)
- The desktop installs approved library plugins at unlock, checked against their hash, in `userData/library-plugins`, and offers **Share to library…** for folder installs and workshop versions. (#42)
- Desktop scripts run through the same frame, under `app://`. Folder installs refuse a script over 1 MB. (#43)

#### Restores

- `restore.sh` records `restored_at` and `backup_taken_at`, and `/api/installation` reports them (migration `0022`). The CLI starts its marks over after a restore and prints when the backup was taken. Browser and desktop show a "Restored from a backup" dialog once per restore. (#33)

#### Desktop

- An encrypted search index in `userData/search-index`, kept only with a trusted keyring and deleted at sign-out. A rebuild opens only pages whose version changed. (#31)
- The contacts mark and key version marks are kept in `userData/trust-marks`, sealed like the search index, so a rollback is still caught after a relaunch. (#35)
- Electron 44.8.0, from 44.7.2. (#46)

#### Development

- A note that Android edits in the source editor pass the CSP. (#30)

## 0.4.0 - 2026-10-15

### Highlights

#### Features

- The desktop app tells you when a newer release is out: a dot on your avatar, and Update available in the account menu, with how to update and a link to the release.

#### Fixes

- The server closes a connection that has sent and taken nothing for 60 seconds. While the AI provider is quiet, assistant replies send a keep-alive every 15 seconds, so a slow reply isn’t cut off.

### Changes

#### Desktop

- Update check: the main process asks GitHub for the latest release at start and every 6 hours, without a token, and keeps the answer in `update.json`. The new bridge call `update()` returns the newer release and how this copy was installed (`install-source`). The account menu shows it, and the top bar's menu button carries the dot in narrow windows. New palette token `update-dot`. (#26)

#### Server

- `server.setTimeout(60_000)`, and a blank line every 15 seconds in the AI stream while the provider is quiet. `docs/operations.md` has a section on idle connections: a reverse proxy's read timeout must be well over 15 seconds, which defaults such as nginx's 60 seconds are. (#27)

#### Development

- A weekly workflow, `electron-patch.yml`, opens an issue when Electron has a newer patch of the pinned major. (#24)
- The restore-lock test waits for terminated backends, which fixes a flaky failure. (#25)

## 0.3.0 - 2026-10-15

### Highlights

#### Features

- Upload a profile picture in Settings → Avatar. It shows in the account menu, the space header and the access lists. Avatars aren’t encrypted like your pages.
- The assistant chats show “Assistant is working…” from the moment you send until the reply finishes.
- The desktop app comes as a .deb for Debian 13 and Ubuntu 24.04 and 26.04, and an .rpm for Fedora 43 and 44, with each release.
- On Arch, the AUR package `wikistow-desktop-bin` installs the desktop app, and now follows each stable release.

#### UI polish

- Buttons look clickable, react to hover and press, show a ring for keyboard focus, and look different when disabled, in every palette.

### Changes

The same code as 0.3.0-rc.1, which tested the new package release path. These are the changes since 0.2.0.

#### App

- Profile avatars: a Settings card to upload, replace or remove one (JPEG, PNG, GIF or SVG, up to 2 MiB), shown through the shared `Avatar` component. (#18)
- A working indicator in the page chat and the plugin workshop, as a polite live status. (#15)
- Every button has a resting cue, hover and press tints, a 2px focus ring and a disabled look, in all four palettes. The dark palettes' `muted-foreground` is a little lighter for contrast. (#19)

#### Server

- Avatars: an `avatars` table (migration `0021`), `PUT` and `DELETE /api/me/avatar`, `GET /api/avatars/:id` without a session, and `GET /api/directory/avatars`. The type is read from the bytes, and SVGs are checked and served sandboxed. (#18)

#### Releases and packaging

- `wikistow-desktop-bin` on the AUR, which installs the release archive on Arch's `electron44`, and `.github/workflows/aur.yml`, which publishes it after each stable release. It replaces the old `aur/PKGBUILD`, which built from source. Its first version, 0.2.0, was published by hand. (#14)
- `.deb` and `.rpm` packages built with nfpm, which bundle Electron and are listed in `SHA256SUMS`. CI installs them on each supported distribution and checks every library resolves. `verify` fails unless Electron is its major's newest patch. Electron 44.7.2, from 44.6.0. (#20)
- Every package writes `/usr/lib/wikistow-desktop/install-source`, as `aur`, `deb` or `rpm`. The `wikistow-desktop` launcher runs the bundled Electron when there is one, and `electron44` otherwise. (#20)

## 0.3.0-rc.1 - 2026-10-15

### Highlights

#### Features

- Upload a profile picture in Settings → Avatar. It shows in the account menu, the space header and the access lists. Avatars aren’t encrypted like your pages.
- The assistant chats show “Assistant is working…” from the moment you send until the reply finishes.
- The desktop app comes as a .deb for Debian 13 and Ubuntu 24.04 and 26.04, and an .rpm for Fedora 43 and 44.

#### UI polish

- Buttons look clickable, react to hover and press, show a ring for keyboard focus, and look different when disabled, in every palette.

### Changes

A release candidate, to prove the `.deb` and `.rpm` release path before 0.3.0.

#### App

- Profile avatars: a Settings card to upload, replace or remove one (JPEG, PNG, GIF or SVG, up to 2 MiB), shown through the shared `Avatar` component. (#18)
- A working indicator in the page chat and the plugin workshop, as a polite live status. (#15)
- Every button has a resting cue, hover and press tints, a 2px focus ring and a disabled look, in all four palettes. The dark palettes' `muted-foreground` is a little lighter for contrast. (#19)

#### Server

- Avatars: an `avatars` table (migration `0021`), `PUT` and `DELETE /api/me/avatar`, `GET /api/avatars/:id` without a session, and `GET /api/directory/avatars`. The type is read from the bytes, and SVGs are checked and served sandboxed. (#18)

#### Releases and packaging

- `wikistow-desktop-bin` on the AUR, which installs the release archive on Arch's `electron44`, and `.github/workflows/aur.yml`, which publishes it after each stable release. It replaces the old `aur/PKGBUILD`, which built from source. A prerelease leaves the AUR alone. (#14)
- `.deb` and `.rpm` packages built with nfpm, which bundle Electron and are listed in `SHA256SUMS`. CI installs them on each supported distribution and checks every library resolves. `verify` fails unless Electron is its major's newest patch. Electron 44.7.2, from 44.6.0. (#20)
- Every package writes `/usr/lib/wikistow-desktop/install-source`, as `aur`, `deb` or `rpm`. The `wikistow-desktop` launcher runs the bundled Electron when there is one, and `electron44` otherwise. (#20)

## 0.2.0 - 2026-10-14

### Highlights

#### Features

- The first release from the public repository. WikiStow is a self-hosted encrypted wiki for people and their agents, with a browser app, a Linux desktop app and a command-line client.
- Pages are encrypted on your device before they reach the server. Write them in Markdown. Drafts save as you type, and readers see the versions you publish.
- Spaces hold folders and pages. Share a space or a folder with people as readers or editors.
- Edit in the source editor, the visual editor, or both side by side. Link pages with [[wikilinks]], search what you can read, and export a space to open in Obsidian.
- Give pages a banner and an emoji, and pick one of four palettes: Midnight slate, Warm charcoal, OLED black or Light.
- Agents read and write through the command-line client, each with its own keys and only where you let it.
- An optional AI assistant chats beside a page, through the provider the server’s operator sets up.
- The desktop app keeps its sign-in in the system keyring, and runs plugins, which you can build with the assistant in the plugin workshop.

### Changes

Everything before this release was built in a private repository. This release starts the public history, so its notes describe what it has rather than what changed. `README.md` and `wikistow.md` at this tag describe it in full.

#### Releases and packaging

- One version for every package, set with `node scripts/version.ts`, starting at 0.2.0. A release build shows `0.2.0` in the account menu, and any other build adds its commit, as `0.2.0+5b9e5ec4`. (#13)
- CI on GitHub Actions: checks, unit, integration and browser tests, the builds, a smoke test of the bundles, and web and desktop e2e. Pull requests get a read-only token and publish nothing. (#13)
- The server image on GHCR: `ghcr.io/skint007/wikistow:0.2.0`, `:0.2` and `:latest`. Each push to `main` publishes `sha-<commit>`. (#13)
- A GitHub Release for each `v*` tag, with `wikistow-desktop-<version>.tar.gz` and `SHA256SUMS`. (#13)
