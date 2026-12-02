# WikiStow

A wiki for family and friends to keep personal knowledge and share selected documents. People and their existing agents work on the same pages under explicit permissions.

## People and access

**Account**
A person's identity in the installation. Account access is separate from access to that person's encrypted documents.

**Administrator**
A member who manages registration, invitations, accounts, and service settings. This role does not grant access to private content. Suspending an account blocks its access to the server, but doesn't remove it from shares; an owner does that.

**Agent identity**
A named identity belonging to one account, with its own credentials, attribution, and limited content permissions. An agent never receives more authority than its owner currently has. Its person gives it a name while approving it, picks the folders it may use, and is the only one who seals folder keys to it. Its edits are shown as the agent's, for its person.

**Agent credential**
The bearer token an enrolled agent uses to reach the server. It authenticates the agent; the agent's own keys decrypt content. Revoking the agent, resetting the owner's password, or an administrator's revoke ends it for good. It doesn't take back folder keys the agent already holds; an owner rotates the keys for that.

**Chat assistant**
An agent identity the person's own app runs for the page chat, rather than a CLI. The app enrolls it itself and keeps its keys in the person's encrypted contacts record. It reads with its own grants, and changes nothing until the person approves each of its proposals.

**Proposal**
A change a chat assistant worked out (a new page or folder, an edit or rename of a draft, a move) and showed the person instead of making. Approving makes exactly that change, as the assistant, if nothing it was based on changed meanwhile; otherwise the assistant has to propose again.

**AI provider**
The one AI service an installation's operator configures for the assistant. The server forwards conversations to it with its key, which no client sees. Content a person sends to the assistant leaves end-to-end encryption; tools the model asks for run in the person's app.

**Contact**
A person whose key your app has pinned. The contact keeps the name and email it had when first seen, and the app always shows the contact by those, never by names the server supplies later. Your contacts are kept in an encrypted record that only you and your agents can read; their names and emails are readable by you alone.

**Group**
A named set of people, and their agents, within one space, that a folder or the space is shared with as one. Only the space's owners manage it and read its name. It holds no keys: each member gets the folder keys sealed to them. Built in Milestone 5. An agent in a group gets nothing until its person confirms the group, on their Agents page.
_Avoid_: Team, role.

**Effective access**
A person's access in a share: the highest of their direct role there and the roles of their groups that have the share. Any one of these keeps them in.

**Waiting for keys**
A member of a share who holds no keys of its current version at their current key: one a group brings in before an owner's app has sealed to them, one left unticked in a rotation, or one who replaced their keys. They read what their keys open, but change nothing there until an owner gives them access.

**Grant**
Permission for a person or agent to access a space or a folder, never a single page. It applies to the folder's current and future descendants. A person's grant is their membership of a share, directly or through a group; an agent's grant is a folder its person picked for it, or a group it follows.

**Reader**
A person or agent allowed to read published versions of a page.

**Editor**
A person or agent allowed to read and change a page's draft as well as read its published versions.

**Publisher**
An editor with the additional authority to publish a page's draft.

**Space owner**
A person responsible for a space and its membership. Owners hold every key in the space, and are the only ones who share, remove people and rotate keys. A space always has at least one owner. Any owner can remove an owner, themself included, unless that would leave none; a transfer is the old owner adding the new one and then removing themself.

**Accepted owner**
An owner your app trusts for a space. Your app accepts itself in a space it created; otherwise it accepts whoever first gave it keys or named it as an owner there, asking you first when you were made an owner, and then anyone an accepted owner signed a statement for when adding a co-owner. Your app reads content from any owner it ever accepted, but uses keys only from those you haven't removed for anything else (writing, rotating, moving, publishing and passing keys to your agents), and seals only to accepted owners the server still lists. An owner you removed stays out until you add them again.
_Avoid_: Trusting an owner because the server lists them.

## Sharing and trust

**Share**
A space or folder that has its own folder keys and members. Shares don't nest: no share sits inside another. Content outside every share is readable by the space's owners only. **Stopping sharing** ends a share: its content is the owners' alone again, and its members keep only what they already had.
_Avoid_: Sharing a page; pages are shared with people only through their folder. A public link is the one way to show a single page, to anyone.

**Folder key**
A key that opens the content of one share. Each key version of a share has a **draft key** and a **published key**. Editors and owners hold both; readers hold only the published key, so they can never read drafts. Folder and space names use the published key.

**Key version**
One generation of a share's folder keys. Members receive every key version, so they can read the share's retained history. New content is always saved under the current key version, and the server refuses saves under an older one.

**Key rotation**
An owner making a new key version and sealing it only to the people who keep access. It happens when someone is removed, and when an owner chooses to, for example after an agent is revoked. The removed person keeps the older versions, so what they could already read stays readable to them.
_Avoid_: Rekey. Replacing a person's own identity keys is identity key rotation, a different thing.

**Pinned key**
The first public key your app saw for a person, kept in your contacts. If the server later shows a different key for them, your app warns you and stops sharing with them until you confirm the new key. A key the person replaced themself, which their earlier key vouches for, moves the pin with a notice instead.
_Avoid_: Verified key, safety code.

**Identity key rotation**
A person replacing their own identity keys with new ones, as when the old ones may have leaked: **Replace my keys**, in Settings → Vault and keys. They get a new vault, passphrase and recovery key under the same identity ID, and a rotation statement both keys sign. The people they share with follow it to the new key without the key-change warning, what the person signed before stays theirs, and the shares they're in get new folder keys. Not recovery, which opens the same keys with the recovery key.
_Avoid_: Key reset, re-keying, key change (a key the app can't follow).

**Rotation statement**
What a person's old and new keys both sign when they replace their keys: the old key by its hash, the new keys, and the last contacts version the old key signed. A person's **rotation chain** is their statements in order, from one key to a later one; an app that checks the chain moves its pin along it.

**Earlier key**
A key of a person's that a rotation chain has moved past. It counts for opening only: what it signed before still checks, but nothing is sealed to it, and what it seals or signs counts for no writing and accepts no owner. The person's own vault keeps theirs as **retired** keys.

**Following**
Your app moving a contact's pin to their new key along a checked rotation chain, with a one-time notice showing both fingerprints. **Declining** it (**Not them?**) moves the pin back, and no device of yours follows that chain again. A decline closes nothing where an owner accepted the key, but the app says where, and who.

**Rotated owner**
An owner who replaced their keys. A rotation doesn't carry ownership, so other owners' and members' apps keep them at their earlier key, for opening only, until a co-owner adds them again. In a space they own alone nobody can: its members keep what they had and open nothing new, and the person can copy it into a new space.

**Add again**
A co-owner making a rotated owner an owner again at their new key, after checking its fingerprint, as after any key change. The other choice is removing them as an owner.

**Finishing**
After replacing their keys, the person giving each share of the spaces they own new keys, so nothing more is saved under keys the old one opens. It is one confirm, **Finish replacing your keys**, offered at each unlock until it's done, with the members only the old key gave access listed unticked.

**Rekeyed**
A member who replaced their keys, given every key version of a share at their new key by a rotation (**Rotate keys and give access**). Only a rotation gives them keys again.

**Shared with me**
The list of shares you are a member of. Each shows the shared folder's name and who shared it, never the names of the folders above it.

## Content

**Space**
A named collection of folders and pages with its own ownership and sharing rules. Personal and shared spaces are the same kind of collection.
_Avoid_: Public space when access requires membership.

**Folder**
A container within a space with one parent and any number of child folders or pages.

**Page**
A document with one location, an editable draft, and zero or more published versions. Its title and Markdown content belong to each version.

**Order**
How a folder, or the top of a space, lists what is in it, the same for everyone who sees it. By name, folders first, until an editor puts something in place; then the folder has an order of its own, folders and pages mixed, until someone chooses **Sort by name**. Each item's place in it is its position.
_Avoid_: Sort order (a person's own choice, which this isn't), rank, index.

**Draft**
The current unpublished content of a page. Editors can see it; readers cannot.

**Published version**
An immutable version made available to a page's readers by a publisher. Later edits do not change it.

**Unpublish**
Withdrawing a page's published versions from its readers. The server hides them; no keys change. Readers who already read a version keep it.

**Public link**
A long random web address that shows one page's published version to anyone who has it, with no account. While it's on, the server keeps a readable copy of that version; turning it off deletes the copy, and turning it on again makes a new address. The person who turned it on is its sharer, and it stays on only while they can publish the page. Not the same as publishing, which shows a page to its readers.
_Avoid_: Publish to web.

**Publication**
A page in another space that receives explicitly published versions from a source page. It has its own audience and does not expose the source's drafts or history.

**Publication source**
The page and version a publication was copied from. It is recorded only inside the publication's encrypted content.

**Copy**
A page or folder, with everything under it, sealed again as new pages and folders at a destination, into any space; or everything in a space, into another, for its owners. A page brings only its current draft and published version, and the copy has no tie to its source, unlike a publication. A move between spaces is a copy that deletes its source; its old addresses then open the new place for anyone who can open it there. A move within a space keeps the page, its history and its address, and rewraps keys only when it crosses into or out of a share.
Older text also calls a publication's destination page a copy (protocol section 13, the interface design), and a public link keeps a readable copy; the protocol names this one "a copy of kind `copy` or `move`" where it could be confused.
_Avoid_: Transfer (that is handing a space to another owner), duplicate, clone.

**Trash**
Where a deleted page or folder waits, with everything under it, for 30 days before it is deleted for good. Only the space's owners see it, and they can restore it from there.
_Avoid_: Recycle bin, archive.

**Attachment**
A file referenced by a page version, such as an image or downloadable script. It has the same audience as the version that includes it, and its key travels inside that version.

**Comment**
A note on a page by someone who can read it, about the whole page or a passage it quotes, in a thread of replies that can be resolved. One **for readers** is read by everyone who reads the page; one **for editors** only by those who can read its draft. ADR 0014.
_Avoid_: Annotation, note, remark.

**Conflict**
A save over a page's draft that someone else saved after the version the save was based on. Nothing is saved until the person chooses what the draft should be.
_Avoid_: Collision, sync error.

**Merge**
Combining two drafts made from the same version into one: changes to different parts of the page are kept from both, and the person chooses where both changed the same part, then reviews the result before it saves. Built as ADR 0013 decided: for a draft someone else saved, an offline change that came back as a conflict, and another window's change.
_Avoid_: Auto-merge, rebase, sync.

**Live session**
The editors who have a page's draft open, editing one shared copy of it and seeing each other's changes as they type, sealed so that only the draft's audience can read them. One of their apps saves the shared copy as the page's draft. Writers outside it, such as agents and offline changes, still meet a conflict. Built as decided in ADR 0015.
_Avoid_: Collaboration mode, co-editing room, multiplayer.

**Kept for offline**
What a device holds, sealed for one person, so pages open with no connection: the published version and, for editors, the draft of each kept page, the images they show, and the trees, with titles only for kept pages. The desktop keeps every page; the browser the pages opened on it, or every page if asked. Accepted in ADR 0009: kept and kept current while online (step 2), read when the server doesn't answer (step 3), and the version an offline change is based on kept until it is resolved (step 6).
_Avoid_: Cached, synced.

**Offline change**
A draft, new page or new folder made, a folder renamed, a page or folder deleted or moved within its share, a page published, or a page renamed from its menu (a draft and its publish), while the app couldn't reach the server (#330 added renames and deletes, #331 moves and publishing, #816 page renames). It waits on the device, sealed, naming what it was based on, and is sent in order once the server answers, so a page changed meanwhile is the usual conflict. Built as accepted in ADR 0009 (step 6).
_Avoid_: Outbox, pending sync.

**Clip**
What the WikiStow browser extension hands the person's desktop app to save: a link with a note, the selected text, a simplified article, the whole page, or a screenshot, with the folder, title and tags chosen in its popup. The app makes it a new page as a **draft**, as the signed-in person, sealed like any page, with the address as its `source` property; a clip never publishes. Accepted in ADR 0017; the app saves clips (step 4), and the extension isn't built yet.
_Avoid_: Bookmark, capture, snippet.

**Clip host**
The small program, `wikistow-clip-host`, that the browser starts for the extension through native messaging, shipped beside the desktop app. It only relays messages between the browser and the running app, over a socket or named pipe only the person can open once both sides prove they hold the app's token, and starts the app when it's closed. It holds no keys and keeps nothing. Built as accepted in ADR 0017 (step 2).
_Avoid_: Native app, bridge, proxy, local server.

**Template**
A page in a folder named Templates that new pages can start from. Its `{{variables}}` are filled in by the person making the page; the copy is an ordinary page with no tie to its template.
_Avoid_: Blueprint, page type.

**Property**
A key and its value in a page's frontmatter, such as `servings: 4`. Its type is whatever its value reads as; nothing declares it.
_Avoid_: Field, attribute, metadata (folder metadata is something else).

**Property reference**
Inline code such as `` `=servings` `` or `` `=[[Page]].servings` `` that shows a property's value in a page's body.
_Avoid_: Variable (template variables are filled once, when a page is made), placeholder.

**Search by meaning**
Finding pages by what they mean as well as by their words, with a small embedding model the person's own app runs over the pages it can read. Each page's passages become vectors, sealed on the device and never sent anywhere. Word matches come first; **By meaning** lists other pages close in meaning below them. Built as decided in ADR 0016.
_Avoid_: Semantic search, AI search, vector search.

**Query table**
A `wikistow-query` code block, shown as a table of the pages that match it, as each viewer can see them.
_Avoid_: Dataview, database view.

**Wikilink**
A link written as `[[Page title]]` that resolves to a page in the same space by title. It follows the page when the page is renamed.

**Recovery key**
A secret a person saves outside the application to regain access to encrypted content if they lose their vault passphrase and authorized devices.

**Vault passphrase**
A secret used to unlock a person's encrypted keys. It is distinct from the account password and is not disclosed to the service.

## Plugins

**Plugin**
Code, styles or both that a person installs to change how WikiStow looks and works. In the desktop app it comes from a folder on that computer or from the server's **plugin library**; in the browser, from the library, or for its author a development folder loaded in one tab. Never from a page.
_Avoid_: Extension, add-on.

**Plugin library**
The plugins members uploaded to their server. Each is **Shared**, listed to everyone signed in there, or **Only me**, listed only to its owner and to people who already installed it; its owner chooses. Installing is **approving** one version's hash; the approvals live in the person's own encrypted account data and follow them to every device. Uploading a plugin installs it for its owner.
_Avoid_: Store, marketplace (nothing is sold or rated).

**Plugin draft**
A plugin being made or changed in the workshop: its source files, saved on the server as the assistant writes them, so the work carries over between devices. Up to 10 per account. One starts empty, from a library version's source (**Change with the assistant**; someone else's plugin becomes a copy under a new ID of the person's own), or from a project folder. Publishing one uploads the version in the preview to the **plugin library** and installs it for the person. Its owner may share it with named people, who change its files and run the workshop on it, each with their own conversation; only the owner proposes or publishes it.
_Avoid_: Draft on its own (pages have drafts), workspace, project.

**Plugin proposal**
A copy of someone else's plugin, sent back from its draft to the plugin's owner under the original ID: its files, against the version the copy started from. The owner reviews what changed by file, then opens it as a **plugin draft** of their own, to publish as a new version, or declines it.
_Avoid_: Proposal on its own (a chat assistant's are **proposals**), pull request, fork.

**Theme plugin**, **script plugin**, **app plugin**
A plugin's trust level, from what it contains: styles only; code in an isolated worker that reaches pages only through checked requests; or code running in the app's page with the app's own trust.
_Avoid_: Sandboxed app plugin; app plugins aren't isolated.

**Plugin theme**
A theme a plugin adds to the theme picker: a stylesheet setting the app's tokens over a built-in palette, chosen on one device. The account's built-in choice is its **palette**.
_Avoid_: Skin, custom palette.

**Region**
A documented place in the app's interface that app plugins draw into (the rail, a plugin page, a page's toolbar, header, footer, aside and panel, a settings section, the editor's toolbar), also named by a `data-region` attribute for styles. Most only take additions beside the app's own content. A **replaceable region** (the rail, a space's sidebar and home, a folder's page, a page's text as read, the search results) can show one plugin's view in place of the app's own part, only where the plugin's **plugin access** reaches (the rail needs none). The app's own part stays the default, and comes back in safe mode, where the plugin can't read, or when its view fails. With the rail replaced, safe mode is the way back to plugin settings. The editors, the ways back to plugin settings, and anywhere keys, trust or audience are decided are never replaceable.
_Avoid_: Slot, extension point (the internal registries), skin.

**Plugin access**
The spaces and folders a person lets one plugin read or write for their account, within the person's own access.
_Avoid_: Grant, which is a share membership or an agent's folder.

**Plugin block**
A fenced code block in a page that names a plugin, which shows and edits it where that plugin is enabled. Elsewhere it is ordinary code. A plugin can also **claim a fence language**, such as `dataview`, so the blocks an imported vault already has are drawn as one of its blocks; where two claim one, the first in Settings' order draws it unless the person chooses another. Its inline counterpart is **claimed inline code**, inline code naming a plugin, kept exactly as written and drawn by the plugin where it runs; it can show and set the page's properties, as a block can, and a script plugin's is one field bound to a property, which the app draws in the line of text. A script plugin's block is a form: **fields**, whose values are lines of the block's text, and **outputs**, which the script calculates from them and which are never stored.
_Avoid_: Page script; pages never carry code.

**Workshop**
Where a person builds a plugin with the assistant, in the browser, on a phone or in the desktop app: a conversation on one **plugin draft**, numbered **versions** built from its files in the page, and a **preview** that runs one version against **sample pages**, the workshop's own disposable pages. A real page enters only as a copy the person makes. The conversation, its versions and samples are kept with the draft, copies left out, until **Clear conversation** or the draft is deleted.
_Avoid_: Sandbox (the preview isn't one for app code), staging.

**Safe mode**
The desktop app, or one browser tab, running with no plugins loaded, to turn off one that broke the app.
