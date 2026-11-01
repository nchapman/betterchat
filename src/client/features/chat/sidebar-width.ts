export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 380;
export const SIDEBAR_DEFAULT = 260;
export const SIDEBAR_WIDTH_KEY = 'betterchat.sidebar-width';

export function boundSidebarWidth(width: number): number {
  return Number.isFinite(width)
    ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)))
    : SIDEBAR_DEFAULT;
}

export function keyboardSidebarWidth(
  width: number,
  key: string,
): number | undefined {
  switch (key) {
    case 'ArrowLeft':
      return boundSidebarWidth(width - 10);
    case 'ArrowRight':
      return boundSidebarWidth(width + 10);
    case 'Home':
      return SIDEBAR_MIN;
    case 'End':
      return SIDEBAR_MAX;
    case 'Enter':
      return SIDEBAR_DEFAULT;
    default:
      return undefined;
  }
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
type Preference = { width: number; failed: boolean };
// Resolve storage inside the catch boundary: even accessing localStorage can throw.
export function readSidebarWidth(storage: () => Storage): Preference {
  try {
    const raw = storage().getItem(SIDEBAR_WIDTH_KEY);
    const width = raw === null || raw.trim() === '' ? NaN : Number(raw);
    return {
      width:
        Number.isInteger(width) && width >= SIDEBAR_MIN && width <= SIDEBAR_MAX
          ? width
          : SIDEBAR_DEFAULT,
      failed: false,
    };
  } catch {
    return { width: SIDEBAR_DEFAULT, failed: true };
  }
}

export function saveSidebarWidth(
  storage: () => Storage,
  width: number,
): Preference {
  const bounded = boundSidebarWidth(width);
  try {
    storage().setItem(SIDEBAR_WIDTH_KEY, String(bounded));
    return { width: bounded, failed: false };
  } catch {
    return { width: bounded, failed: true };
  }
}
