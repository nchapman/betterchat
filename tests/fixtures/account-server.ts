import { resolve } from 'node:path';
import { readConfig } from '../../src/server/config.js';
import { startServer } from '../../src/server/start.js';
import { WebSearchService } from '../../src/server/services/web-search.js';
import { PublicUrlError } from '../../src/server/services/public-url.js';

// Code-only injection: no DNS, network-policy environment switch, or broad bypass.
startServer({
  frontendDirectory: resolve('dist/client'),
  webSearch: new WebSearchService(
    readConfig(process.env).webSearch,
    fetch,
    Date.now,
    async (url) => {
      if (url !== 'https://example.com/')
        throw new PublicUrlError(
          400,
          'Only the exact public fixture URL is allowed.',
        );
      return { requestedUrl: url, finalUrl: url, checkedUrls: [url] };
    },
  ),
});
