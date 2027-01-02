# OpenExtract

Save a conversation as a PDF, listen to an old voicemail or find every photo someone sent you. OpenExtract is a free, open-source iPhone backup extractor for Windows, Mac and Linux. It reads your backup on your computer.

**[Download OpenExtract](https://www.openextract.app/?ref=gh-readme#download)** · [How it works](https://www.openextract.app/how-it-works) · [Troubleshooting](https://www.openextract.app/fixes) · [Build from source](#build-from-source)

[![Downloads](https://img.shields.io/github/downloads/charleswest775/openextract/total?label=downloads&color=d97757)](https://github.com/charleswest775/openextract/releases)
[![Latest release](https://img.shields.io/github/v/release/charleswest775/openextract?label=latest&color=7a9a7a)](https://github.com/charleswest775/openextract/releases/latest)

**Backup access and unlimited exports will stay free.** No account, trial or subscription required.

[![A sample history in People, with messages, calls and voicemail from one person arranged by date.](website/static/img/screens/people-1000.webp)](website/static/img/screens/people-2000.webp)

## Quick start

[Download the desktop app](https://github.com/charleswest775/openextract/releases/latest) for Windows 10 or 11, macOS on Apple silicon, or Linux (x86-64). Then choose how to start.

- **Already have a backup?** Select it in the list or choose **Open a backup folder**. You can open a local backup without the phone. If it's encrypted, you'll need its backup password.
- **Have your iPhone?** Connect it by cable, unlock it and choose **Back up my iPhone**. Tap **Trust** on the phone if prompted. Choose a destination, review encryption and select **Start Backup**. Keep the phone connected until it finishes.

On Windows, install Apple Devices if prompted when connecting a phone. On Linux, a connected phone needs `usbmuxd`. On macOS, reading Finder backups may require Full Disk Access. Follow the app's prompt and reopen OpenExtract after granting access.

Open **People**, pick a person and review your shared history. The Save button says what it saves: **Save everything**, or what you've picked, such as **Save 114 messages**. Only items present in the backup are available. [Check why something might be missing](https://www.openextract.app/fixes#pictures-only-in-icloud).

<details>
<summary>Linux installation and AppImage troubleshooting</summary>

- **Ubuntu, Debian, Mint, Pop!_OS:** download the `.deb` and open it, or install it from a terminal, then start OpenExtract from your app menu.
  ```bash
  sudo apt install ./openextract_*_amd64.deb
  ```
- **Other distros:** use the `.AppImage` (`chmod +x` it first). AppImages need FUSE 2, which Ubuntu 22.04 and later no longer install by default. If it fails with `dlopen(): error loading libfuse.so.2`, install FUSE 2 (`libfuse2t64` on Ubuntu 24.04+, `libfuse2` on Ubuntu 22.04 and Debian, `fuse-libs` on Fedora, `fuse2` on Arch), or run it without FUSE.
  ```bash
  ./OpenExtract-*.AppImage --appimage-extract-and-run
  ```

</details>

## Features

| What you want to do | Where to start |
| --- | --- |
| Find a word or name | Search across messages, WhatsApp, notes, people, calls, voicemail, calendar and web history. Open a match in context. |
| Preserve a conversation | Save iMessage, SMS or [WhatsApp](https://www.openextract.app/use-cases/export-whatsapp-chats-from-iphone-backup?ref=gh-readme) as PDF, HTML, CSV or plain text. |
| Collect one person's history | People brings messages, WhatsApp, calls, voicemail and their attachments together by date. |
| Save photos and audio | Copy photos and videos, as the originals or as JPEG photos, play voicemails or save [Voice Memos](https://www.openextract.app/use-cases/export-voice-memos-from-iphone-backup?ref=gh-readme). |
| Revisit a date | Open a day in Year to explore the Timeline, including notes and web history. |
| Move data to another app | Export contacts as vCard or CSV, [calendars](https://www.openextract.app/use-cases/export-calendar-from-iphone-backup?ref=gh-readme) as ICS and [podcast subscriptions](https://www.openextract.app/use-cases/export-podcasts-from-iphone-backup?ref=gh-readme) as OPML. |

## Screenshots

All examples use a fictional backup. Expand a collection and select any image to see it full size.

<details>
<summary>Search, People and Address book</summary>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/search-2000.webp"><img src="website/static/img/screens/search-1000.webp" width="100%" alt="Search results for a word across the whole backup: notes, messages and web pages, with the first note previewed and every match highlighted."></a>
      <br><b>Search</b> — One box searches messages, WhatsApp, notes, calls, voicemail, people and web history.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/search-match-2000.webp"><img src="website/static/img/screens/search-match-1000.webp" width="100%" alt="A conversation opened from a search result at the matching message, with the word highlighted and arrows to step through the other matches."></a>
      <br><b>Straight to the message</b> — A result opens the conversation at that exact message.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/people-2000.webp"><img src="website/static/img/screens/people-1000.webp" width="100%" alt="A person's page in People: their messages, calls and voicemail in one list by date, with a link to their card in the address book."></a>
      <br><b>People</b> — Everyone you were in touch with, with your messages, calls and voicemails together.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/address-book-2000.webp"><img src="website/static/img/screens/address-book-1000.webp" width="100%" alt="The Address book: saved cards with names, companies, phone numbers and emails, each linking to that person's history."></a>
      <br><b>Address book</b> — The saved contact cards. Save them as vCard or CSV.
    </td>
  </tr>
</table>

</details>

<details>
<summary>Messages, group chats and WhatsApp</summary>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/messages-2000.webp"><img src="website/static/img/screens/messages-1000.webp" width="100%" alt="A text conversation, including a photo of a lake sent in the thread."></a>
      <br><b>Messages</b> — Read any conversation, with the photos that were sent in it.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/group-chat-2000.webp"><img src="website/static/img/screens/group-chat-1000.webp" width="100%" alt="A group chat with other people's messages labeled by who sent them and a mountain photo in the thread."></a>
      <br><b>Group chats</b> — Group threads show who said what.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/whatsapp-2000.webp"><img src="website/static/img/screens/whatsapp-1000.webp" width="100%" alt="A WhatsApp group chat beside the list of chats: a reply that quotes an earlier message, emoji reactions under messages and a photo of a lake."></a>
      <br><b>WhatsApp</b> — Chats, groups and broadcast lists, with replies, reactions and photos.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/whatsapp-chat-2000.webp"><img src="website/static/img/screens/whatsapp-chat-1000.webp" width="100%" alt="A WhatsApp chat in Spanish: two photos of a rose garden, a missed call, a voice message playing in the app and a 22-minute call."></a>
      <br><b>Voice messages and calls</b> — Play voice messages in the app. See which calls you missed and how long others lasted.
    </td>
  </tr>
</table>

</details>

<details>
<summary>Photos, calls, voicemail, notes and web history</summary>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/photos-2000.webp"><img src="website/static/img/screens/photos-1000.webp" width="100%" alt="The Photos screen: All Photos, Favorites and Hidden at the top of the sidebar, then the albums, with the National parks folder open, beside a grid of landscape photos."></a>
      <br><b>Photos</b> — Photos in the backup, with Favorites, Hidden and your albums in the folders you made.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/album-2000.webp"><img src="website/static/img/screens/album-1000.webp" width="100%" alt="An album inside a folder, open with Save album at the top: photos of hot springs, bison and waterfalls."></a>
      <br><b>Albums</b> — Each album in the folder you made for it. Its Save button copies just that one.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/calls-2000.webp"><img src="website/static/img/screens/calls-1000.webp" width="100%" alt="The Calls screen: a table of calls with who, when, how long, direction and the app used."></a>
      <br><b>Calls</b> — Every call with its date, length and direction, including FaceTime.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/voicemail-2000.webp"><img src="website/static/img/screens/voicemail-1000.webp" width="100%" alt="The Voicemail screen: saved voicemails, each with the caller, date and length, and one opened to play."></a>
      <br><b>Voicemail</b> — Saved voicemails with who called and when. Play them or save the audio.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/notes-2000.webp"><img src="website/static/img/screens/notes-1000.webp" width="100%" alt="The Notes screen with a note listing national parks visited and planned."></a>
      <br><b>Notes</b> — Read an unlocked Apple Note and save it as a PDF, web page or text.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/web-history-2000.webp"><img src="website/static/img/screens/web-history-1000.webp" width="100%" alt="Web history: Safari visits with a bar chart of the most visited sites."></a>
      <br><b>Web history</b> — Pages visited, the sites visited most, and the hours you browse.
    </td>
  </tr>
</table>

</details>

<details>
<summary>Timeline, Year, backup details, podcasts, Voice Memos and Calendar</summary>

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/timeline-2000.webp"><img src="website/static/img/screens/timeline-1000.webp" width="100%" alt="The Timeline: messages, calls, photos, voicemails, notes and web visits in one list, newest first, with filters by type, person and date."></a>
      <br><b>Timeline</b> — Messages, calls, photos, voicemails, notes and web visits in one list, by date.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/year-2000.webp"><img src="website/static/img/screens/year-1000.webp" width="100%" alt="The Year view: one square per day, darker on busier days, with filters by type and person."></a>
      <br><b>Year</b> — A whole year at a glance. Click a day to open it in the Timeline.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/details-2000.webp"><img src="website/static/img/screens/details-1000.webp" width="100%" alt="Backup details: counts of messages, photos, address book cards, calls, notes and voicemails, messages sent and received, the top conversations and photo stats."></a>
      <br><b>Backup details</b> — What the backup holds, who you message most, and when.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/podcasts-2000.webp"><img src="website/static/img/screens/podcasts-1000.webp" width="100%" alt="The Podcasts screen with a show open: whether it's followed, its feed address, and the episodes listened to, each marked played, in progress, saved or downloaded, with buttons to get the audio or open the episode page."></a>
      <br><b>Podcasts</b> — The shows you follow and every episode you played. Save your subscriptions for another podcast app.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/voice-memos-2000.webp"><img src="website/static/img/screens/voice-memos-1000.webp" width="100%" alt="The Voice Memos section in OpenExtract, opened on a made-up sample backup: 11 recordings, about 3 hours 28 minutes in all, with Favorites, a folder called Site visits and Recently Deleted down the side. A recording called DD presentation run-through is open, with a player, Open in another app and Save buttons, and its transcript. Above it, Frog pond tour is marked Favorite and Permit comments call is marked Kept in iCloud only."></a>
      <br><b>Voice Memos</b> — Recordings with transcripts where available. Play them, or save them all as audio files named by date.
    </td>
    <td width="50%" valign="top">
      <a href="website/static/img/screens/calendar-2000.webp"><img src="website/static/img/screens/calendar-1000.webp" width="100%" alt="The Calendar section in OpenExtract, opened on a made-up sample backup: All calendars, with 3 events upcoming and 29 past as of the backup on June 28, 2026. A dentist cleaning on July 9 is open, showing when, where, two alerts and its Home calendar. Down the side are the calendars by account, On My iPhone and iCloud (Home and Work), with US Holidays and Found in Mail under Other calendars."></a>
      <br><b>Calendar</b> — Every event, upcoming and past, by calendar. Save them as .ics files for another calendar app.
    </td>
  </tr>
</table>

</details>

## Privacy

OpenExtract reads and decrypts backups locally. It does not upload your backup. Choose a local folder for exported files if you want to keep them out of cloud sync.

Optional online actions include update checks and downloads, sending feedback or a thank-you, and installing Apple Devices on Windows. After you submit a problem report, the app can check its status. [See what gets sent](https://www.openextract.app/privacy) or [report a security issue privately](SECURITY.md).

## License and support

OpenExtract is [MIT licensed](LICENSE) for personal and commercial use. Charles West develops it independently. [Contribute what it's worth to you](https://www.openextract.app/support) or [tell Charles what didn't work](https://www.openextract.app/fixes#not-here). Contributions are optional, including the [suggested business rates](https://www.openextract.app/support#business). Everyone gets the same features.

## Build from source

For development, use Node.js 20 with npm and Python 3.11 to match CI. Clone [ios-backup-core](https://github.com/charleswest775/ios-backup-core) alongside OpenExtract. Run the following in a new development directory.

```bash
git clone https://github.com/charleswest775/ios-backup-core.git
git clone https://github.com/charleswest775/openextract.git
cd openextract
```

Follow the [development setup](CONTRIBUTING.md#development-setup) to check out the pinned parser version, install dependencies and run the app. On macOS, a development build may need Full Disk Access for the terminal to read Finder backups.

## Architecture

The React and TypeScript interface communicates with Electron over IPC. Electron starts a Python process that reads the backup and returns results over JSON-RPC on standard input and output. The desktop installer includes the Python engine.

| Directory | Responsibility |
| --- | --- |
| [src](src/) | Views, interaction and export controls |
| [electron](electron/) | Windows, dialogs, IPC and engine lifecycle |
| [python](python/) | Backup creation, parsing, search and file generation |
| [website/static](website/static/) | Public website, guides and API handlers |
| [scripts](scripts/) | Builds, checks and release tooling |

For packaged builds, follow the [release guide](RELEASING.md). See the [experimental data bundle](docs/BUNDLE.md) for integrations.

## Contributing

Start with the [contributor guide](CONTRIBUTING.md) and [testing guide](docs/TESTING.md). Reports about backup compatibility, export accuracy and accessibility are especially useful. Use fictional records in examples and never attach a personal backup to an issue.

## Writing

Charles writes about what our phones keep on the [OpenExtract blog](https://www.openextract.app/blog) and Medium.

- [The journal you never meant to keep](https://medium.com/@charles.west_98012/the-journal-you-never-meant-to-keep-c1858cb5a065)
- [The Fortress of Nothing Matters](https://medium.com/@charles.west_98012/the-fortress-of-nothing-matters-65a7b01aeaf6)
- [Your iPhone Has Been Writing Your Diary. You Just Can't Read It Yet.](https://medium.com/@charles.west_98012/your-iphone-has-been-writing-your-diary-you-just-cant-read-it-yet-30cafde69261)
