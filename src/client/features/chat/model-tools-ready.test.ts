import { describe, expect, it } from 'vitest';
import { resolveDefaults } from '../../../shared/context';
import type { ModelSummary } from '../../../shared/models';
import type { ProviderSummary } from '../../../shared/providers';
import { isToolModelReady } from './model-tools-ready';

const provider: Pick<ProviderSummary, 'id' | 'modelOverrides'> = {
  id: 'shared-provider',
};
const metadata: Pick<ModelSummary, 'capabilities' | 'contextWindow'> = {
  capabilities: { toolCalling: true },
  contextWindow: 128000,
};

describe('model tool readiness', () => {
  it('enables catalog-resolved tools when the provider omits owner-only overrides', () => {
    expect(isToolModelReady(provider, 'model', metadata)).toBe(true);
  });

  it('lets an explicit false override win over catalog tool support', () => {
    expect(
      isToolModelReady(
        { ...provider, modelOverrides: [{ id: 'model', toolCalling: false }] },
        'model',
        metadata,
      ),
    ).toBe(false);
  });

  it('lets an explicit true override win over a catalog false', () => {
    expect(
      isToolModelReady(
        { ...provider, modelOverrides: [{ id: 'model', toolCalling: true }] },
        'model',
        { ...metadata, capabilities: { toolCalling: false } },
      ),
    ).toBe(true);
  });

  it('inherits tool support when the exact override changes only context', () => {
    expect(
      isToolModelReady(
        {
          ...provider,
          modelOverrides: [{ id: 'model', contextWindow: 64000 }],
        },
        'model',
        { capabilities: { toolCalling: true } },
      ),
    ).toBe(true);
  });

  it('ignores overrides for other models', () => {
    expect(
      isToolModelReady(
        { ...provider, modelOverrides: [{ id: 'other', toolCalling: true }] },
        'model',
        { ...metadata, capabilities: {} },
      ),
    ).toBe(false);
  });

  it('requires declared support and a positive effective context limit', () => {
    for (const capabilities of [undefined, {}, { toolCalling: false }]) {
      expect(
        isToolModelReady(provider, 'model', { ...metadata, capabilities }),
      ).toBe(false);
    }
    for (const contextWindow of [undefined, 0, -1]) {
      expect(
        isToolModelReady(provider, 'model', { ...metadata, contextWindow }),
      ).toBe(false);
    }
    expect(
      isToolModelReady(
        {
          ...provider,
          modelOverrides: [
            { id: 'model', toolCalling: true, contextWindow: 0 },
          ],
        },
        'model',
        metadata,
      ),
    ).toBe(false);
  });

  it('accepts configured context when catalog context is unavailable', () => {
    expect(
      isToolModelReady(
        provider,
        'model',
        { capabilities: { toolCalling: true } },
        8192,
      ),
    ).toBe(true);
  });

  it('uses configured context before provider and catalog context without falling back', () => {
    const overriddenProvider = {
      ...provider,
      modelOverrides: [{ id: 'model', contextWindow: 0 }],
    };
    expect(isToolModelReady(overriddenProvider, 'model', metadata, 8192)).toBe(
      true,
    );
    for (const contextWindow of [0, -1]) {
      expect(isToolModelReady(provider, 'model', metadata, contextWindow)).toBe(
        false,
      );
    }
  });

  it('uses the server defaults precedence: conversation, project, then preferences', () => {
    const preferences = {
      instructions: '',
      model: '',
      parameters: { contextWindow: 8192 },
    };
    const project = {
      instructions: '',
      model: '',
      parameters: { contextWindow: 16384 },
    };
    for (const [selectedProject, settings, expected] of [
      [undefined, undefined, 8192],
      [project, undefined, 16384],
      [project, { parameters: { contextWindow: 32768 } }, 32768],
      [project, { parameters: { temperature: 0.5 } }, 16384],
      [project, { parameters: { contextWindow: 0 } }, 0],
    ] as const) {
      const contextWindow = resolveDefaults(
        preferences,
        selectedProject,
        settings,
      ).parameters?.contextWindow;
      expect(contextWindow).toBe(expected);
      expect(
        isToolModelReady(
          provider,
          'model',
          { capabilities: { toolCalling: true } },
          contextWindow,
        ),
      ).toBe(expected > 0);
    }
  });

  it('still requires actual tool capability with configured context', () => {
    for (const capabilities of [undefined, {}, { toolCalling: false }]) {
      expect(isToolModelReady(provider, 'model', { capabilities }, 8192)).toBe(
        false,
      );
    }
    expect(isToolModelReady(provider, 'model', undefined, 8192)).toBe(false);
  });

  it('requires an explicit saved connection and exact selected model', () => {
    expect(isToolModelReady(undefined, 'model', metadata)).toBe(false);
    expect(isToolModelReady(provider, '', metadata)).toBe(false);
    expect(isToolModelReady(provider, 'model', undefined)).toBe(false);
  });
});
