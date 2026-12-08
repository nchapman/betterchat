import type { MouseEvent, ReactNode } from 'react';
import { isDesktop } from '../api/connection';
import { saveFile } from '../api/files';

/**
 * A link to an API file. On the web it is a plain same-origin link; on desktop
 * the click fetches the file with the bearer token and saves it, because an
 * `<a>` cannot carry an Authorization header and relative URLs would resolve
 * against the webview origin.
 */
export function FileLink({
  path,
  filename,
  className,
  children,
}: {
  path: string;
  filename?: string;
  className?: string;
  children: ReactNode;
}) {
  const desktop = isDesktop();
  return (
    <a
      className={className}
      href={path}
      target={desktop ? undefined : '_blank'}
      rel="noreferrer"
      onClick={
        desktop
          ? (event: MouseEvent) => {
              event.preventDefault();
              void saveFile(path, filename);
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}
