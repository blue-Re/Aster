import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Icon } from './icons';
import { useI18n } from '../lib/i18n';
import { isLocalModel, modelLocationLabel, modelSourceLabel } from '../lib/models';
import { formatTokenUnit } from '../lib/tokens';
import type { Model } from '../types';

type ModelScope = 'all' | 'local' | 'cloud';

type MenuPosition = { left: number; bottom: number; width: number; maxHeight: number };

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function ModelOption({
  model,
  selected,
  onChoose,
}: {
  model: Model;
  selected: boolean;
  onChoose: (id: string) => void;
}) {
  const { t } = useI18n();
  const local = isLocalModel(model);
  const disabled = model.enabled === false;
  return (
    <button
      type="button"
      className={`model-option ${selected ? 'selected' : ''}`}
      disabled={disabled}
      onClick={() => onChoose(model.id)}
      title={disabled ? t('modelPicker.disabledHint') : model.description || model.name}
    >
      <span className={`model-option-icon ${local ? 'local' : 'cloud'}`}>
        <Icon name={local ? 'laptop' : 'cloud'} size={15} />
      </span>
      <span className="model-option-main">
        <span className="model-option-title-row">
          <strong className="model-option-name">{model.name}</strong>
          {(model.capabilities ?? []).includes('reasoning') && (
            <span className="model-cap-tag">{t('modelPicker.reasoning')}</span>
          )}
          {(model.capabilities ?? []).includes('vision') && <span className="model-cap-tag">{t('modelPicker.vision')}</span>}
          {disabled && <span className="model-cap-tag muted">{t('common.disabled')}</span>}
        </span>
        <span className="model-option-meta">
          {t('modelPicker.meta', { model: model.modelName, context: formatTokenUnit(model.contextWindow), source: modelSourceLabel(model, t) })}
        </span>
      </span>
      {selected ? <Icon name="check" size={15} className="model-option-check" /> : null}
    </button>
  );
}

function ModelGroup({
  title,
  kind,
  models,
  value,
  onChoose,
}: {
  title: string;
  kind: 'local' | 'cloud';
  models: Model[];
  value: string;
  onChoose: (id: string) => void;
}) {
  if (models.length === 0) return null;
  return (
    <section className="model-group" aria-label={title}>
      <div className="model-group-title">
        <Icon name={kind === 'local' ? 'laptop' : 'cloud'} size={13} />
        <span>{title}</span>
        <span className="count">{models.length}</span>
      </div>
      <div className="model-group-list">
        {models.map((model) => (
          <ModelOption key={model.id} model={model} selected={model.id === value} onChoose={onChoose} />
        ))}
      </div>
    </section>
  );
}

export function ModelPicker({
  models,
  value,
  onChange,
  onOpenChange,
  disabled = false,
}: {
  models: Model[];
  value: string;
  onChange: (id: string) => void;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ModelScope>('all');
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const selected = models.find((model) => model.id === value) ?? null;
  const localModels = useMemo(() => models.filter((model) => isLocalModel(model)), [models]);
  const cloudModels = useMemo(() => models.filter((model) => !isLocalModel(model)), [models]);

  const setMenuOpen = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
      if (next) {
        setQuery('');
        setScope('all');
      }
    },
    [onOpenChange],
  );

  const updatePosition = useCallback((): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const composer = trigger.closest('.composer') as HTMLElement | null;
    const anchor = (composer ?? trigger).getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.min(460, Math.max(280, anchor.width), viewportWidth - 24);
    const preferredLeft = anchor.left;
    const left = clamp(preferredLeft, 12, viewportWidth - width - 12);
    const bottom = Math.max(12, viewportHeight - anchor.top + 10);
    const maxHeight = Math.max(220, Math.min(540, anchor.top - 22));
    setPosition({ left, bottom, width, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onReflow = (event: Event) => {
      const target = event.target;
      if (event.type === 'scroll' && target instanceof Node && menuRef.current?.contains(target)) return;
      updatePosition();
    };
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, setMenuOpen, updatePosition]);

  const keyword = query.trim().toLowerCase();
  const matchesQuery = useCallback(
    (model: Model) =>
      !keyword ||
      [model.name, model.modelName, model.description, model.baseUrl ?? ''].some((field) =>
        field.toLowerCase().includes(keyword),
      ),
    [keyword],
  );
  const filteredLocal = localModels.filter(matchesQuery);
  const filteredCloud = cloudModels.filter(matchesQuery);
  const showLocal = scope !== 'cloud';
  const showCloud = scope !== 'local';
  const hasResults =
    (showLocal && filteredLocal.length > 0) || (showCloud && filteredCloud.length > 0);

  const choose = (id: string) => {
    onChange(id);
    setMenuOpen(false);
    triggerRef.current?.focus();
  };

  const localSelected = selected ? isLocalModel(selected) : false;
  const menu = open
    ? createPortal(
        <div
          ref={menuRef}
          className="model-popover"
          role="dialog"
          aria-label={t('modelPicker.selectLabel')}
          style={{
            left: position?.left ?? 12,
            bottom: position?.bottom ?? 80,
            width: position?.width ?? 420,
            maxHeight: position?.maxHeight ?? 420,
            visibility: position ? 'visible' : 'hidden',
          }}
        >
          <div className="model-popover-head">
            <div>
              <strong>{t('modelPicker.switchTitle')}</strong>
              <span>{t('modelPicker.switchSubtitle')}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setMenuOpen(false)}
              title={t('common.close')}
              aria-label={t('modelPicker.closeLabel')}
            >
              <Icon name="close" size={13} />
            </button>
          </div>

          <div className="model-picker-search">
            <Icon name="search" size={14} />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('modelPicker.searchPlaceholder')}
              aria-label={t('modelPicker.searchLabel')}
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} title={t('nav.clearSearch')} aria-label={t('nav.clearSearch')}>
                <Icon name="close" size={11} />
              </button>
            )}
          </div>

          <div className="model-scope-tabs" role="tablist" aria-label={t('modelPicker.sourceLabel')}>
            {(
              [
                ['all', t('common.all'), models.length],
                ['local', t('common.local'), localModels.length],
                ['cloud', t('common.cloud'), cloudModels.length],
              ] as Array<[ModelScope, string, number]>
            ).map(([id, label, count]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={scope === id}
                className={`model-scope-tab ${scope === id ? 'active' : ''}`}
                onClick={() => setScope(id)}
              >
                {label}
                <span>{count}</span>
              </button>
            ))}
          </div>

          <div className="model-popover-body">
            {showLocal && (
              <ModelGroup
                title={t('modelPicker.localGroup')}
                kind="local"
                models={filteredLocal}
                value={value}
                onChoose={choose}
              />
            )}
            {showCloud && (
              <ModelGroup
                title={t('modelPicker.cloudGroup')}
                kind="cloud"
                models={filteredCloud}
                value={value}
                onChoose={choose}
              />
            )}
            {!hasResults && (
              <div className="model-picker-empty">
                {models.length === 0 ? t('modelPicker.noModels') : t('modelPicker.noMatches')}
              </div>
            )}
          </div>

          <div className="model-popover-foot">
            <span>{t('modelPicker.footer')}</span>
            <Link to="/settings?tab=models" onClick={() => setMenuOpen(false)}>
              {t('modelPicker.manage')}
            </Link>
          </div>
        </div>,
        document.body,
      )
    : null;

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`model-picker-trigger ${open ? 'is-open' : ''}`}
        disabled={disabled}
        onClick={() => setMenuOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('modelPicker.selectLabel')}
        title={
          selected
            ? t('modelPicker.triggerTitle', {
                name: selected.name,
                model: selected.modelName,
                source: selected.baseUrl ?? t('models.builtin'),
              })
            : t('modelPicker.selectModel')
        }
      >
        <span className={`model-trigger-icon ${localSelected ? 'local' : 'cloud'}`}>
          <Icon name={localSelected ? 'laptop' : 'cloud'} size={13} />
        </span>
        {selected && <span className={`model-kind-tag ${localSelected ? 'local' : 'cloud'}`}>{modelLocationLabel(selected, t)}</span>}
        <span className="model-trigger-name">{selected?.name ?? t('modelPicker.selectModel')}</span>
        <Icon name="chevron" size={12} className="model-trigger-chevron" />
      </button>
      {menu}
    </div>
  );
}
