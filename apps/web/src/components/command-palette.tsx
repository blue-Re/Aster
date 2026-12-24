import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../lib/i18n';

export type PaletteAction = {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
};

export function CommandPalette({
  open,
  onClose,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  actions: PaletteAction[];
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return actions;
    return actions.filter((action) => action.label.toLowerCase().includes(keyword));
  }, [actions, query]);

  useEffect(() => {
    if (index >= filtered.length) setIndex(0);
  }, [filtered.length, index]);

  if (!open) return null;

  return (
    <div
      className="palette-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-label={t('commandPalette.label')}>
        <input
          className="palette-input"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('commandPalette.placeholder')}
          aria-label={t('commandPalette.inputLabel')}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClose();
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setIndex((current) => Math.min(current + 1, Math.max(filtered.length - 1, 0)));
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setIndex((current) => Math.max(current - 1, 0));
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              const action = filtered[index];
              if (action) {
                onClose();
                action.run();
              }
            }
          }}
        />
        <div className="palette-list">
          {filtered.map((action, actionIndex) => (
            <button
              key={action.id}
              className={`palette-item ${actionIndex === index ? 'active' : ''}`}
              onMouseEnter={() => setIndex(actionIndex)}
              onClick={() => {
                onClose();
                action.run();
              }}
            >
              <span>{action.label}</span>
              {action.hint ? <span className="palette-hint">{action.hint}</span> : null}
            </button>
          ))}
          {filtered.length === 0 && <div className="palette-empty">{t('commandPalette.empty')}</div>}
        </div>
      </div>
    </div>
  );
}
