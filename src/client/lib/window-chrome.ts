/**
 * Desktop window chrome. The Tauri shell defines `window.__BETTERCHAT_TITLEBAR__`
 * via an initialization script: `traffic-lights` on macOS (native buttons float
 * over the app-drawn band) or `window-buttons` on Windows/Linux (the window has
 * no decorations and the app draws min/max/close). It is undefined in a normal
 * browser, so every chrome feature is a no-op on the web.
 */
export type ChromeStyle = 'traffic-lights' | 'window-buttons';

declare global {
  interface Window {
    __BETTERCHAT_TITLEBAR__?: ChromeStyle;
  }
}

/** The chrome style this window got from the shell, or undefined on the web. */
export const windowChrome: ChromeStyle | undefined =
  window.__BETTERCHAT_TITLEBAR__;
