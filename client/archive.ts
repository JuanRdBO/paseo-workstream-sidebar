import type { ToastApi } from "@getpaseo/plugin/client/ui";

/** The daemon's archive_workspace_response. It reports failure in `error`; it does not reject. */
type ArchiveResult = {
  error?: string | null;
  /** Set when the record archived but the daemon kept the worktree folder (dirty and no force). */
  directoryLeftBehind?: { reason: string } | null;
};

/** Archive, then toast anything that went wrong. Never rejects. */
export async function archiveWorkspace(archive: () => Promise<unknown>, toast: Pick<ToastApi, "error" | "show">) {
  try {
    const result = (await archive()) as ArchiveResult | undefined;
    if (result?.error) toast.error(result.error);
    else if (result?.directoryLeftBehind)
      toast.show(`Archived, but Paseo kept its folder: ${result.directoryLeftBehind.reason}`, { variant: "warning" });
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Close the confirm first, then archive, like Paseo's own sidebar. The daemon hides the row at
 * once (archivingAt), but deleting a worktree takes seconds; the dialog must not wait for that.
 */
export function confirmArchive(close: () => void, archive: () => Promise<unknown>, toast: Pick<ToastApi, "error" | "show">) {
  close();
  return archiveWorkspace(archive, toast);
}
