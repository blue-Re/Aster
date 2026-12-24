import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Icon } from './icons';
import { useI18n } from '../lib/i18n';

export type SelectOption = { value: string; label: string; hint?: string; disabled?: boolean };

/** 下拉菜单的最大 / 最小高度；空间不足时按视口剩余空间收缩并在菜单内部滚动 */
const MENU_MAX_HEIGHT = 280;
const MENU_MIN_HEIGHT = 88;
const MENU_GAP = 5;
const VIEWPORT_PADDING = 10;

export function Select({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  placeholder,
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
  const { t } = useI18n();
  const effectivePlaceholder = placeholder ?? t('common.choose');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dropUp, setDropUp] = useState(false);
  const [menuMaxHeight, setMenuMaxHeight] = useState(MENU_MAX_HEIGHT);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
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

  // 根据触发器在视口中的位置决定展开方向：下方放不下、且上方空间更大时向上翻转，
  // 同时把菜单高度约束在可用空间内，保证内容始终可以通过菜单内部滚动看到。
  const updatePlacement = useCallback((): void => {
    const trigger = triggerRef.current;
    const menu = listRef.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - MENU_GAP - VIEWPORT_PADDING;
    const spaceAbove = rect.top - MENU_GAP - VIEWPORT_PADDING;
    const naturalHeight = Math.min(MENU_MAX_HEIGHT, menu.scrollHeight);
    const shouldDropUp = spaceBelow < naturalHeight && spaceAbove > spaceBelow;
    const available = shouldDropUp ? spaceAbove : spaceBelow;
    setDropUp(shouldDropUp);
    setMenuMaxHeight(
      Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, Math.floor(available))),
    );
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePlacement();
  }, [open, options.length, updatePlacement]);

  useEffect(() => {
    if (!open) return;
    const onReflow = (event: Event): void => {
      const target = event.target;
      // 菜单自身滚动不需要重新定位
      if (event.type === 'scroll' && target instanceof Node && listRef.current?.contains(target)) {
        return;
      }
      updatePlacement();
    };
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [open, updatePlacement]);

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
      className={`select-root select-${variant} ${size === 'sm' ? 'select-sm' : ''} ${
        open ? 'is-open' : ''
      } ${open && dropUp ? 'drop-up' : ''} ${className}`}
    >
      <button
        ref={triggerRef}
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
          {selected ? selected.label : effectivePlaceholder}
        </span>
        <Icon name="chevron" size={12} className="select-chevron" />
      </button>
      {open && (
        <div
          className="select-menu"
          role="listbox"
          ref={listRef}
          aria-label={ariaLabel}
          style={{ maxHeight: menuMaxHeight }}
        >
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
