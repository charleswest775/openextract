/** Where a backup is, under its details in a list. The whole path, however long: its end is often what differs. */
export default function BackupFolderPath({ path }: { path?: string }) {
  return path ? <div className="mt-0.5 text-xs text-text-tertiary break-words">{path}</div> : null;
}
