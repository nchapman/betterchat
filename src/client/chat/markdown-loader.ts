let pending: ReturnType<typeof load> | undefined;

function load() {
  return import('./rich-markdown').then(({ MarkdownText }) => ({
    default: MarkdownText,
  }));
}

/** The renderer chunk, downloaded once and shared by render and prefetch. */
export function loadRichMarkdown() {
  if (!pending) {
    pending = load();
    // A prefetch can reject before React subscribes; the rendering boundary
    // shows the failure, so swallow the rejection here to avoid noise.
    pending.catch(() => {});
  }
  return pending;
}

/** Start the renderer download before the first reply needs it. */
export function preloadRichMarkdown() {
  loadRichMarkdown();
}
