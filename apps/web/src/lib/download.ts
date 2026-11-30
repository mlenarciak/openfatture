/**
 * Saves a blob as a file through a temporary `<a download>`.
 *
 * The object URL must outlive the click: `click()` only schedules the download, and revoking the URL in the same
 * task can cancel it (Firefox and Safari) or save an empty file. It is revoked after 40 s, the delay FileSaver.js
 * settled on; until then the blob only holds memory.
 */
export const REVOKE_DELAY_MS = 40_000;

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}
