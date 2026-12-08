import { useEffect, useState } from 'react';
import { isDesktop } from '../api/connection';
import { fetchFileBlob } from '../api/files';

/**
 * A src an `<img>` can load: the path itself on the web, where the same-origin
 * cookie authenticates the request, or a fetched blob URL on desktop, where
 * an image request cannot carry the bearer token.
 */
export function useFileSrc(path: string | undefined): string | undefined {
  const desktop = isDesktop();
  const [blobUrl, setBlobUrl] = useState<string>();
  useEffect(() => {
    if (!desktop || !path) return;
    let objectUrl: string | undefined;
    let active = true;
    fetchFileBlob(path)
      .then((url) => {
        objectUrl = url;
        if (active) setBlobUrl(url);
        else URL.revokeObjectURL(url);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [desktop, path]);
  return desktop ? blobUrl : path;
}
