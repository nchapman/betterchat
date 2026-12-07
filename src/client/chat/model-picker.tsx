import { ChevronDown, Eye, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Model, ModelRef } from '../../shared/api';
import { useModels } from '../api/queries';
import { modelKey, readModelPreferences, toggleFavorite } from '../lib/storage';
import { Button } from '../ui/button';
import { Input } from '../ui/form';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { findModel } from './models';

const toRef = (model: Model): ModelRef => ({
  providerId: model.providerId,
  modelId: model.id,
});

/** Picks a model, with favorites and recents first and a filter box. */
export function ModelPicker({
  value,
  onChange,
}: {
  value: ModelRef | null;
  onChange: (model: ModelRef) => void;
}) {
  const models = useModels().data?.models ?? [];
  const selected = findModel(models, value);
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="model-picker popover-trigger"
          aria-label="Choose model"
        >
          <span>
            {selected?.name ?? (value ? value.modelId : 'Choose a model')}
          </span>
          <ChevronDown size={14} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-[min(22rem,80vw)]">
        <ModelList
          models={models}
          value={value}
          onSelect={(model) => {
            onChange(model);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function ModelList({
  models,
  value,
  onSelect,
}: {
  models: Model[];
  value: ModelRef | null;
  onSelect: (model: ModelRef) => void;
}) {
  const [filter, setFilter] = useState('');
  const [prefs, setPrefs] = useState(readModelPreferences);

  const sections = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const matches = models.filter(
      (m) =>
        !query ||
        `${m.name} ${m.id} ${m.providerName}`.toLowerCase().includes(query),
    );
    const byKey = new Map(matches.map((m) => [modelKey(toRef(m)), m]));
    const pick = (refs: ModelRef[]) =>
      refs
        .map((ref) => byKey.get(modelKey(ref)))
        .filter((m): m is Model => !!m);
    const favorites = pick(prefs.favorites);
    const recents = pick(prefs.recents).filter((m) => !favorites.includes(m));
    const providers = new Map<string, Model[]>();
    for (const model of matches) {
      const list = providers.get(model.providerName) ?? [];
      list.push(model);
      providers.set(model.providerName, list);
    }
    return [
      ['Favorites', favorites] as const,
      ['Recent', recents] as const,
      ...[...providers].map(([name, list]) => [name, list] as const),
    ].filter(([, list]) => list.length > 0);
  }, [models, filter, prefs]);

  const favoriteKeys = new Set(prefs.favorites.map(modelKey));
  const selectedKey = value ? modelKey(value) : '';

  return (
    <div className="model-list">
      <Input
        autoFocus
        placeholder="Search models"
        aria-label="Search models"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <div className="model-list-scroll" role="listbox" aria-label="Models">
        {models.length === 0 && (
          <p className="muted empty">No models. Add a provider in Settings.</p>
        )}
        {sections.map(([title, list]) => (
          <section key={title}>
            <h3>{title}</h3>
            {list.map((model) => {
              const key = modelKey(toRef(model));
              const isFavorite = favoriteKeys.has(key);
              return (
                <div
                  key={key}
                  className="model-option"
                  aria-selected={key === selectedKey}
                  role="option"
                >
                  <button
                    type="button"
                    className="model-option-main"
                    onClick={() => onSelect(toRef(model))}
                  >
                    <span>{model.name}</span>
                    {model.vision && <Eye size={13} aria-label="Vision" />}
                  </button>
                  <Button
                    variant={isFavorite ? 'subtle' : 'ghost'}
                    size="icon-sm"
                    aria-pressed={isFavorite}
                    aria-label={isFavorite ? 'Remove favorite' : 'Add favorite'}
                    onClick={() => {
                      toggleFavorite(toRef(model));
                      setPrefs(readModelPreferences());
                    }}
                  >
                    <Star size={13} />
                  </Button>
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}
