import { ChevronDown, Eye, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { Model, ModelRef } from '../../shared/api';
import { useModels, useUser } from '../api/queries';
import { modelKey, readModelPreferences, toggleFavorite } from '../lib/storage';
import { Button } from '../ui/button';
import { Input } from '../ui/form';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { findModel } from './models';

const toRef = (model: Model): ModelRef => ({
  providerId: model.providerId,
  modelId: model.id,
});

/** Moves focus between the model buttons, wrapping at either end. */
function moveFocus(scope: HTMLElement, delta: number) {
  const items = Array.from(
    scope.querySelectorAll<HTMLButtonElement>('.model-option-main'),
  );
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    at === -1
      ? delta > 0
        ? 0
        : items.length - 1
      : (at + delta + items.length) % items.length;
  items[next]?.focus();
}

/** Picks a model, with favorites and recents first and a filter box. */
export function ModelPicker({
  value,
  onChange,
}: {
  value: ModelRef | null;
  onChange: (model: ModelRef) => void;
}) {
  const query = useModels();
  const models = query.data?.models ?? [];
  const selected = findModel(models, value);
  const owner = useUser().role === 'owner';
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
        {query.isPending ? (
          <p className="muted empty" role="status">
            Loading models…
          </p>
        ) : models.length ? (
          <ModelList
            models={models}
            value={value}
            onSelect={(model) => {
              onChange(model);
              setOpen(false);
            }}
          />
        ) : (
          <div className="grid justify-items-start gap-3">
            <p className="muted text-sm">
              {query.isError
                ? 'Could not load models.'
                : owner
                  ? 'No models available. Add or check a provider in model settings.'
                  : 'No models available. Ask the workspace owner to configure a provider.'}
            </p>
            {query.isError && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void query.refetch()}
                disabled={query.isFetching}
              >
                Try again
              </Button>
            )}
            {owner && (
              <Button asChild variant="secondary" size="sm">
                <Link to="/settings/models" onClick={() => setOpen(false)}>
                  Open model settings
                </Link>
              </Button>
            )}
          </div>
        )}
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

  // Arrow keys work from the filter box too, so the handler sits above it.
  return (
    <div
      className="model-list"
      onKeyDown={(event) => {
        const delta =
          event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (!delta) return;
        event.preventDefault();
        moveFocus(event.currentTarget, delta);
      }}
    >
      <Input
        autoFocus
        placeholder="Search models"
        aria-label="Search models"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      {/* Rows are buttons, not options: each carries its own favourite
          toggle, and a listbox option may not contain interactive content.
          Arrow keys step through the buttons. */}
      <div className="model-list-scroll">
        {sections.length === 0 && (
          <p className="muted empty" role="status">
            No matching models.
          </p>
        )}
        {sections.map(([title, list]) => (
          <section key={title}>
            <h3>{title}</h3>
            {list.map((model) => {
              const key = modelKey(toRef(model));
              const isFavorite = favoriteKeys.has(key);
              return (
                <div key={key} className="model-option">
                  <button
                    type="button"
                    className="model-option-main"
                    aria-current={key === selectedKey || undefined}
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
