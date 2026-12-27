# Files extraction

The Files section lists what a person keeps in the iPhone's Files app under **On My iPhone** (On My iPad, On My iPod touch).

## Where the files are

Domain `AppDomainGroup-group.com.apple.FileProvider.LocalStorage`, folder `File Provider Storage/`. There is no database: each file is in the backup's manifest under its own name and folders, with its size and dates. `ios_backup_core.extractors.files` reads that list without opening any file, so an encrypted backup's files are decrypted only when one is opened or saved.

Files in `.Trash/` are the app's Recently Deleted. `.DS_Store` files are left out.

## What isn't included

- **iCloud Drive**, and other services such as Dropbox: iCloud Drive's files are never in an iPhone backup.
- **Folders other apps show under On My iPhone.** Each is that app's own `Documents` folder, in its own domain. A backup doesn't say which apps show theirs in Files, and many keep private data there.

## Engine calls (`python/files_app.py`)

| Call | What it does |
|---|---|
| `list_files` | Every file: `id`, `name`, `folder`, `extension`, `size`, `modified`, `created`, `is_deleted`. `empty_reason: "no_files"` when there are none |
| `get_file` | A copy of one file (`file_id`) under its own name, to open in another app. Programs, scripts and archives come back with `openable: false`, and the app only shows them in their folder |
| `export_files` | A `Files` folder with the iPhone's folders inside, Recently Deleted apart. `file_ids` with `in_folder` saves just those; `file_ids` alone saves them straight into the folder picked |

Saved files keep the date they were last changed. A save never overwrites a file. Names a computer can't hold are adjusted, and names over 80 characters are cut short.

## What has been checked

Generated backups, plain and encrypted. In the public iOS 15.3.1 backup (`pub-hickman-15.3.1`) the folder is there but empty, so a real backup with files in it hasn't been read yet, and neither has a real `.Trash`.
