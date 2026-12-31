# WikiStow desktop app: privacy

Last updated: December 24, 2026

WikiStow is a self-hosted encrypted wiki. The desktop app connects to the WikiStow server you choose, which is run by you, your organization or someone you trust. WikiStow's developers don't run that server and receive none of your data from it or from the app. The app has no analytics, tracking, advertising or crash reporting.

The web clipper browser extension has [its own policy](https://github.com/skint007/wikistow/blob/main/docs/web-clipper-privacy.md).

## What goes to your server

**Encrypted on your computer first, so the server can't read it:** page text and titles, folder and space names, attachments and comments.

**Readable by the server, and so by whoever runs it:**

- your name, email address and profile picture;
- your sign-in details: a hash of your password, and your sessions with their IP address and browser or app details;
- how things are arranged and shared: which spaces, folders and pages exist (by ID, not name), who has access to them, and the names of your agents;
- activity: who saved, shared, commented or edited what, when, and how large it was.

**Readable only if you choose it:**

- **Public links.** Turning on a page's public link sends the server a readable copy of its published version, which anyone with the link can open.
- **AI assistant.** This is off unless your server's administrator sets it up. What you send it passes through your server to the AI provider they chose, whose own privacy policy applies. The server doesn't store prompts or replies.

People and agents you share a page with can read it. An agent may pass what it reads to the AI service it runs on.

Whoever runs your server decides how long it keeps accounts, logs and backups, and handles requests to see or delete that data.

## What goes anywhere else

- **GitHub:** the app asks GitHub for the list of WikiStow releases when it starts and every six hours, to tell you about updates. There is no setting to turn this off.
- **Google:** on Windows and Linux, the spell checker may download its dictionary for your system's language from Google's servers. What you type isn't sent.
- **Sites you clip from:** when you save a web page with the clipper, the app downloads that page's images from the sites that host them. It sends no cookies, but tells them the address of the site you clipped from, without the exact page.

As with any connection, these services see your IP address. Their own privacy policies apply.

## What stays on your computer

- **Encrypted:** pages kept for offline use, changes waiting to be sent, and the search index. Your sign-in, and your vault key if you choose **Remember on this computer**, are protected by your system's credential store.
- **Not encrypted:** the address of your server, your account details and a passphrase-locked copy of your vault key, which let you unlock the app offline; and app settings, such as the window's position and words you add to the spell checker.

Signing out deletes that account's sign-in, remembered vault key, offline pages and settings on this computer. Other accounts signed in to in the app keep theirs until you sign out of each. Uninstalling on Windows leaves the app's data in `%APPDATA%\WikiStow Desktop`, so sign out first, then delete that folder if you want everything gone.

## Changes and questions

Changes to this policy appear in this file's history. WikiStow is [open source](https://github.com/skint007/wikistow), so you can check any of this in the code. Ask questions in [the repository's issues](https://github.com/skint007/wikistow/issues), which are public, so leave out anything private.
