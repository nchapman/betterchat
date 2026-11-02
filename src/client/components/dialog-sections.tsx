import { useId, type ReactNode, type KeyboardEvent } from 'react';

/** Separate independent dialog tasks without discarding their in-progress forms. */
export function DialogSections<T extends string>({
  label,
  value,
  onChange,
  sections,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  sections: { id: T; label: string; content: ReactNode }[];
}) {
  const id = useId();
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % sections.length;
        break;
      case 'ArrowLeft':
        next = (index + sections.length - 1) % sections.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = sections.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const section = sections[next];
    if (!section) return;
    onChange(section.id);
    document.getElementById(`${id}-${section.id}-tab`)?.focus();
  }
  return (
    <div className="dialog-sections">
      <div className="settings-tabs" role="tablist" aria-label={label}>
        {sections.map((section, index) => (
          <button
            key={section.id}
            type="button"
            role="tab"
            id={`${id}-${section.id}-tab`}
            aria-controls={`${id}-${section.id}-panel`}
            aria-selected={value === section.id}
            tabIndex={value === section.id ? 0 : -1}
            onClick={() => onChange(section.id)}
            onKeyDown={(event) => navigate(event, index)}
          >
            {section.label}
          </button>
        ))}
      </div>
      {sections.map((section) => (
        <div
          key={section.id}
          role="tabpanel"
          id={`${id}-${section.id}-panel`}
          aria-labelledby={`${id}-${section.id}-tab`}
          hidden={value !== section.id}
          className="settings-panel"
        >
          {section.content}
        </div>
      ))}
    </div>
  );
}
