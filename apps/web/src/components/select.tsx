import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from './icons';

export type SelectOption = { value: string; label: string; hint?: string; disabled?: boolean };

export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  placeholder = '请选择',
  className = '',
  variant = 'pill',
  size = 'md',
  disabled = false,
  leading,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
  className?: string;
  variant?: 'pill' | 'field';
  size?: 'sm' | 'md';
  disabled?: boolean;
  leading?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (event: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [open]);

  useEffect(() => {
    if (open) setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
  }, [open, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const choose = (option: SelectOption): void => {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
  };

  const move = (direction: 1 | -1): void => {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + direction + options.length) % options.length;
      if (!options[next].disabled) break;
    }
    setActiveIndex(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) setOpen(true);
      else move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (options[activeIndex] && !options[activeIndex].disabled) choose(options[activeIndex]);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`select-root select-${variant} ${size === 'sm' ? 'select-sm' : ''} ${open ? 'is-open' : ''} ${className}`}
    >
      <button
        type="button"
        className="select-trigger"
        onClick={() => !disabled && setOpen((current) => !current)}
        onKeyDown={onKeyDown}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={title}
        disabled={disabled}
      >
        {leading ? <span className="select-leading">{leading}</span> : null}
        <span className={`select-value ${selected ? '' : 'is-placeholder'}`}>
          {selected ? selected.label : placeholder}
        </span>
        <Icon name="chevron" size={12} className="select-chevron" />
      </button>
      {open && (
        <div className="select-menu" role="listbox" ref={listRef} aria-label={ariaLabel}>
          {options.map((option, index) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              data-index={index}
              className={`select-option ${option.value === value ? 'selected' : ''} ${
                index === activeIndex ? 'active' : ''
              }`}
              disabled={option.disabled}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(option)}
            >
              <span className="select-option-label">{option.label}</span>
              {option.hint ? <span className="select-option-hint">{option.hint}</span> : null}
              {option.value === value ? <Icon name="check" size={13} /> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
