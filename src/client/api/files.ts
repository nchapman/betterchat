import { apiFetch, errorFromResponse } from './client';

/**
 * Downloads an API file with credentials and returns a blob URL. The desktop
 * client needs this because an `<img>` or `<a>` cannot carry the bearer
 * token, and relative URLs would resolve against the webview origin.
 */
export async function fetchFileBlob(path: string): Promise<string> {
  const response = await apiFetch(path);
  if (!response.ok) throw await errorFromResponse(response);
  return URL.createObjectURL(await response.blob());
}

/** Fetches an API file and hands it to the browser as a download. */
export async function saveFile(path: string, filename?: string) {
  try {
    const url = await fetchFileBlob(path);
    const anchor = document.createElement('a');
    anchor.href = url;
    if (filename) anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    // Give the browser time to start reading the blob before releasing it.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch {
    // The link simply stays unresponsive; upload errors surface elsewhere.
  }
}
