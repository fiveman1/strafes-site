/** How long a saved file is kept for the download to copy it, in milliseconds */
export const DOWNLOAD_KEEP_MS = 60_000;

/** Saves a file the page made. */
export function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    // the download has its own copy once started
    setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_KEEP_MS);
}
