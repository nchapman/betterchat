import { Resolver } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP } from 'node:net';

export class PublicUrlError extends Error {
  constructor(
    public readonly status: 400 | 502 | 504,
    message: string,
  ) {
    super(message);
    this.name = 'PublicUrlError';
  }
}

const denied = new BlockList();
// Conservative IANA special-purpose policy, including metadata service ranges.
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '168.63.129.16/32',
]) {
  const [address, prefix] = cidr.split('/');
  denied.addSubnet(address!, Number(prefix), 'ipv4');
}
for (const cidr of [
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
  '3ffe::/16',
]) {
  const [address, prefix] = cidr.split('/');
  denied.addSubnet(address!, Number(prefix), 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
function approve(address: string): void {
  const family = isIP(address);
  if (
    !family ||
    denied.check(address, family === 4 ? 'ipv4' : 'ipv6') ||
    (family === 6 && !globalV6.check(address, 'ipv6'))
  ) {
    throw new PublicUrlError(400, 'Destination is not a public address.');
  }
}
function parse(input: string): URL {
  if (input.length > 2000) throw new PublicUrlError(400, 'URL is too long.');
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new PublicUrlError(400, 'Invalid URL.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && url.port !== '80' && url.port !== '443')
  ) {
    throw new PublicUrlError(
      400,
      'URL scheme, credentials, or port is not allowed.',
    );
  }
  url.hash = '';
  if (url.href.length > 2000) throw new PublicUrlError(400, 'URL is too long.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) approve(host);
  else {
    const labels = host.replace(/\.$/, '').toLowerCase().split('.');
    if (
      labels.length < 2 ||
      labels.some(
        (label) => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
      ) ||
      /^(localhost|local|internal|intranet|lan|home|arpa|test|invalid|example|onion)$/.test(
        labels.at(-1)!,
      )
    ) {
      throw new PublicUrlError(400, 'Destination hostname is not public.');
    }
  }
  return url;
}

interface DnsResolver {
  resolve4(hostname: string): Promise<string[]>;
  resolve6(hostname: string): Promise<string[]>;
  cancel(): void;
}
type RequestFactory = (
  url: URL,
  options: https.RequestOptions & { autoSelectFamily: false },
  callback: (response: http.IncomingMessage) => void,
) => http.ClientRequest;
interface Dependencies {
  resolverFactory?: () => DnsResolver;
  request?: RequestFactory;
}

/** Test seams replace transport, never destination policy. No process-wide agents or DNS cache. */
export function createPublicUrlChecker(dependencies: Dependencies = {}) {
  const request: RequestFactory =
    dependencies.request ??
    ((url, options, callback) =>
      (url.protocol === 'https:' ? https : http).request(
        url,
        options,
        callback,
      ));
  return async function check(
    input: string,
    signal: AbortSignal,
  ): Promise<{
    requestedUrl: string;
    finalUrl: string;
    checkedUrls: string[];
  }> {
    let url = parse(input);
    const requestedUrl = url.href;
    const checkedUrls: string[] = [];
    const end = Date.now() + 20_000;
    while (true) {
      if (checkedUrls.includes(url.href))
        throw new PublicUrlError(400, 'Redirect loop is not allowed.');
      checkedUrls.push(url.href);
      const current = url;
      const location = await new Promise<string | undefined>(
        (resolve, reject) => {
          let resolver: DnsResolver | undefined;
          let req: http.ClientRequest | undefined;
          let response: http.IncomingMessage | undefined;
          let settled = false;
          const finish = (error?: PublicUrlError, redirect?: string) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            resolver?.cancel();
            response?.destroy();
            req?.destroy();
            if (error) reject(error);
            else resolve(redirect);
          };
          const abort = () =>
            finish(new PublicUrlError(504, 'URL check was cancelled.'));
          const timer = setTimeout(
            () => finish(new PublicUrlError(504, 'URL check timed out.')),
            Math.max(0, Math.min(5000, end - Date.now())),
          );
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) {
            abort();
            return;
          }
          void (async () => {
            const host = current.hostname.replace(/^\[|\]$/g, '');
            let addresses = [host];
            if (!isIP(host)) {
              resolver = dependencies.resolverFactory?.() ?? new Resolver();
              const absence = (error: unknown): string[] => {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === 'ENODATA' || code === 'ENOTFOUND') return [];
                throw new PublicUrlError(502, 'Destination DNS lookup failed.');
              };
              const answers = await Promise.all([
                resolver.resolve4(host).catch(absence),
                resolver.resolve6(host).catch(absence),
              ]);
              addresses = answers.flat();
              if (!addresses.length || addresses.length > 16)
                throw new PublicUrlError(
                  400,
                  'Destination DNS answers are not allowed.',
                );
              addresses.forEach(approve);
            }
            if (settled) return;
            const address = addresses[0]!;
            const family = isIP(address) as 4 | 6;
            req = request(
              current,
              {
                method: 'GET',
                agent: false,
                autoSelectFamily: false,
                family,
                maxHeaderSize: 16 * 1024,
                rejectUnauthorized: true,
                servername: isIP(host) ? '' : host,
                lookup: (_hostname, options, callback) => {
                  if (options.all) callback(null, [{ address, family }]);
                  else callback(null, address, family);
                },
                headers: {
                  Accept: 'text/html, application/xhtml+xml, text/plain',
                  'Accept-Encoding': 'identity',
                },
              },
              (incoming) => {
                response = incoming;
                incoming.on('error', () =>
                  finish(
                    new PublicUrlError(502, 'Destination response failed.'),
                  ),
                );
                const status = incoming.statusCode ?? 0;
                if ([301, 302, 303, 307, 308].includes(status)) {
                  if (!incoming.headers.location)
                    finish(
                      new PublicUrlError(
                        502,
                        'Redirect destination is missing.',
                      ),
                    );
                  else finish(undefined, incoming.headers.location);
                  return;
                }
                if (status < 200 || status >= 300) {
                  finish(
                    new PublicUrlError(
                      502,
                      'Destination returned an unsuccessful status.',
                    ),
                  );
                  return;
                }
                const mime = incoming.headers['content-type']
                  ?.split(';')[0]
                  ?.trim()
                  .toLowerCase();
                if (
                  !mime ||
                  ![
                    'text/html',
                    'application/xhtml+xml',
                    'text/plain',
                  ].includes(mime) ||
                  (incoming.headers['content-encoding'] &&
                    incoming.headers['content-encoding'].toLowerCase() !==
                      'identity')
                ) {
                  finish(
                    new PublicUrlError(
                      502,
                      'Destination content type or encoding is not supported.',
                    ),
                  );
                  return;
                }
                if (Number(incoming.headers['content-length']) > 256 * 1024) {
                  finish(
                    new PublicUrlError(
                      502,
                      'Destination response is too large.',
                    ),
                  );
                  return;
                }
                // Only inspect headers. Destroy immediately: no body buffering, decoding, or extraction.
                finish();
              },
            );
            req.on('error', () =>
              finish(new PublicUrlError(502, 'Destination connection failed.')),
            );
            req.end();
          })().catch((error) =>
            finish(
              error instanceof PublicUrlError
                ? error
                : new PublicUrlError(502, 'Destination check failed.'),
            ),
          );
        },
      );
      if (location === undefined)
        return { requestedUrl, finalUrl: url.href, checkedUrls };
      if (checkedUrls.length >= 4)
        throw new PublicUrlError(400, 'Too many redirects.');
      let target: URL;
      try {
        target = new URL(location, url);
      } catch {
        throw new PublicUrlError(400, 'Invalid redirect destination.');
      }
      target = parse(target.href);
      if (url.protocol === 'https:' && target.protocol !== 'https:')
        throw new PublicUrlError(400, 'HTTPS downgrade is not allowed.');
      url = target;
    }
  };
}

export const checkPublicUrl = createPublicUrlChecker();
