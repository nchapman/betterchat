import { describe, expect, it } from 'vitest';
import {
  ChatViewCache,
  chatViewProtection,
  type ChatViewState,
} from './chat-view-cache';

const view = (modelOverride: string | null = null): ChatViewState => ({
  modelOverride,
  providerOverride: null,
  scrollTop: 150,
});

function mount(cache: ChatViewCache, id: string, protectedView = false) {
  expect(cache.admit(id, null).accepted).toBe(true);
  cache.register(id, () => ({ protected: protectedView, view: view(id) }));
}

describe('chat view protection', () => {
  const idle = {
    draft: 'A successfully saved draft',
    edit: {
      messageId: 'message',
      originalText: 'original',
      text: 'saved edit',
    },
    draftError: '',
    conversation: { id: 'chat', revision: 0, messages: [], run: null },
    busy: false,
    disconnected: false,
    error: '',
    pending: null,
  };

  it('allows successfully saved composer and edit drafts to be restored after retirement', () => {
    expect(chatViewProtection(idle)).toBeUndefined();
  });

  it.each([
    { busy: true },
    { disconnected: true },
    { draftError: 'quota exceeded' },
    { error: 'request failed' },
    {
      pending: {
        action: 'send' as const,
        text: 'uncertain',
        requestId: 'request',
        revision: 0,
      },
    },
    {
      conversation: {
        ...idle.conversation,
        run: {
          id: 'run',
          status: 'running' as const,
          awaitingFirstToken: true,
          replacesResponse: false,
        },
      },
    },
  ])('protects unresolved state: %j', (patch) => {
    expect(chatViewProtection({ ...idle, ...patch })).toBeTruthy();
  });

  it('protects unsaved tool configuration and uncertain tool outcomes', () => {
    expect(chatViewProtection(idle, true)).toBe('Tools need attention');
  });
});

describe('chat view cache', () => {
  it('retires the least recently used safe inactive view without exposing capacity management', () => {
    const cache = new ChatViewCache(3);
    mount(cache, 'first');
    mount(cache, 'second');
    mount(cache, 'third');
    cache.admit('first', 'third');
    expect(cache.admit('fourth', 'first')).toEqual({
      accepted: true,
      retired: 'second',
    });
    expect(cache.size).toBe(3);
    expect(cache.has('first')).toBe(true);
    expect(cache.has('second')).toBe(false);
    expect(cache.saved('second')).toEqual(view('second'));
  });

  it('never retires the current chat, protected work, or an unregistered view', () => {
    const cache = new ChatViewCache(3);
    mount(cache, 'current');
    mount(cache, 'working', true);
    cache.admit('unknown', 'current');
    expect(cache.canAdmit('new', 'current')).toBe(false);
    expect(cache.admit('new', 'current')).toEqual({ accepted: false });
    expect(cache.size).toBe(3);
    expect(cache.saved('current')).toBeUndefined();
  });

  it('rechecks live safety at admission instead of trusting an earlier capacity check', () => {
    const cache = new ChatViewCache(2);
    mount(cache, 'current');
    let protectedView = false;
    cache.admit('background', 'current');
    cache.register('background', () => ({
      protected: protectedView,
      view: view('choice'),
    }));
    expect(cache.canAdmit('new', 'current')).toBe(true);
    protectedView = true;
    expect(cache.admit('new', 'current')).toEqual({ accepted: false });
    expect(cache.has('background')).toBe(true);
    protectedView = false;
    expect(cache.admit('new', 'current')).toEqual({
      accepted: true,
      retired: 'background',
    });
  });

  it('allows returning to an existing chat even when all views are protected', () => {
    const cache = new ChatViewCache(2);
    mount(cache, 'first', true);
    mount(cache, 'second', true);
    expect(cache.admit('first', 'second')).toEqual({ accepted: true });
    expect(cache.size).toBe(2);
  });

  it('keeps only lightweight model choices and scroll state for a retired view', () => {
    const cache = new ChatViewCache(1);
    const saved = { ...view('model-id'), providerOverride: 'provider-id' };
    cache.admit('old', null);
    cache.register('old', () => ({ protected: false, view: saved }));
    expect(cache.admit('new', null).accepted).toBe(true);
    saved.modelOverride = 'changed-after-retirement';
    expect(cache.saved('old')).toEqual({
      ...view('model-id'),
      providerOverride: 'provider-id',
    });
    cache.remove('old');
    expect(cache.saved('old')).toBeUndefined();
  });

  it('does not let cleanup from an old instance unregister a newer instance', () => {
    const cache = new ChatViewCache(1);
    cache.admit('chat', null);
    const oldCleanup = cache.register('chat', () => ({
      protected: true,
      view: view(),
    }));
    cache.register('chat', () => ({ protected: false, view: view('new') }));
    oldCleanup();
    expect(cache.admit('replacement', null)).toEqual({
      accepted: true,
      retired: 'chat',
    });
  });

  it('fails closed if a mounted view cannot report its current safety state', () => {
    const cache = new ChatViewCache(1);
    cache.admit('chat', null);
    cache.register('chat', () => {
      throw new Error('unavailable');
    });
    expect(cache.admit('new', null)).toEqual({ accepted: false });
    expect(cache.has('chat')).toBe(true);
  });
});
