import { describe, expect, it } from 'vitest';
import {
  boundSidebarWidth,
  keyboardSidebarWidth,
  readSidebarWidth,
  saveSidebarWidth,
  SIDEBAR_WIDTH_KEY,
} from './sidebar-width';

describe('sidebar width behavior', () => {
  it('bounds and rounds pointer widths while retaining the desktop content minimum', () => {
    expect(boundSidebarWidth(100)).toBe(220);
    expect(boundSidebarWidth(900)).toBe(380);
    expect(760 - boundSidebarWidth(900)).toBe(380);
    expect(boundSidebarWidth(275.6)).toBe(276);
    expect(boundSidebarWidth(NaN)).toBe(260);
  });
  it('supports incremental, endpoint and reset keyboard actions', () => {
    expect(keyboardSidebarWidth(260, 'ArrowLeft')).toBe(250);
    expect(keyboardSidebarWidth(260, 'ArrowRight')).toBe(270);
    expect(keyboardSidebarWidth(220, 'ArrowLeft')).toBe(220);
    expect(keyboardSidebarWidth(380, 'ArrowRight')).toBe(380);
    expect(keyboardSidebarWidth(260, 'Home')).toBe(220);
    expect(keyboardSidebarWidth(260, 'End')).toBe(380);
    expect(keyboardSidebarWidth(380, 'Enter')).toBe(260);
    expect(keyboardSidebarWidth(260, 'Tab')).toBeUndefined();
  });
  it.each([null, '', ' ', 'NaN', 'Infinity', '219', '381', '270.5', '{}'])(
    'ignores invalid stored preference %s',
    (raw) => {
      expect(
        readSidebarWidth(() => ({ getItem: () => raw, setItem: () => {} })),
      ).toEqual({ width: 260, failed: false });
    },
  );
  it('persists only a bounded width and restores it across consumers', () => {
    const values = new Map<string, string>();
    const storage = () => ({
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    });
    expect(saveSidebarWidth(storage, 500)).toEqual({
      width: 380,
      failed: false,
    });
    expect([...values]).toEqual([[SIDEBAR_WIDTH_KEY, '380']]);
    expect(readSidebarWidth(storage)).toEqual({ width: 380, failed: false });
    saveSidebarWidth(storage, 260);
    expect(readSidebarWidth(storage).width).toBe(260);
  });
  it('reports blocked storage access and failed reads/writes without losing usable width', () => {
    const fail = (): never => {
      throw new Error('blocked');
    };
    expect(readSidebarWidth(fail)).toEqual({ width: 260, failed: true });
    expect(saveSidebarWidth(fail, 300)).toEqual({ width: 300, failed: true });
    const storage = () => ({ getItem: fail, setItem: fail });
    expect(readSidebarWidth(storage).failed).toBe(true);
    expect(saveSidebarWidth(storage, 900)).toEqual({
      width: 380,
      failed: true,
    });
  });
});
