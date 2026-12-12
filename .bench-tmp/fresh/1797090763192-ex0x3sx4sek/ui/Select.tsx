import type React from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDownIcon } from './icons';
import './Select.css';

export interface SelectOption {
  value: string;
  label: string;
  /** 次要说明，显示在右侧 */
  hint?: string;
  /** 禁用该项 */
  disabled?: boolean;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** 搜索框，选项较多时建议开启 */
  searchable?: boolean;
  /** 找不到匹配项时的文案 */
  emptyText?: string;
  id?: string;
  className?: string;
  'aria-label'?: string;
}

/** 选项数量超过该值时自动开启搜索 */
const AUTO_SEARCH_THRESHOLD = 10;

/**
 * 自定义下拉选择框：支持键盘操作、搜索、自动上下翻转。
 * 替代浏览器原生 <select>，视觉与设计系统一致。
 */
export const Select: React.FC<SelectProps> = ({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  searchable,
  emptyText = '没有匹配项',
  id,
  className,
  'aria-label': ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [dropUp, setDropUp] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();

  const withSearch = searchable ?? options.length > AUTO_SEARCH_THRESHOLD;
  const selected = options.find((option) => option.value === value);

  const filtered = query
    ? options.filter((option) =>
        `${option.label} ${option.value}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
    : options;

  // 关闭时清理临时状态
  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(-1);
    }
  }, [open]);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // 打开时决定展开方向，并聚焦搜索框 / 选中项
  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom;
      setDropUp(spaceBelow < 280 && rect.top > spaceBelow);
    }
    const index = filtered.findIndex((option) => option.value === value);
    setActiveIndex(Math.max(index, 0));
    if (withSearch) searchRef.current?.focus();
  }, [open, withSearch, value, filtered]);

  // 让高亮项保持在可视区
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const list = listRef.current;
    const item = list?.children[activeIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  const commit = (option: SelectOption) => {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (disabled) return;

    if (!open) {
      if (
        event.key === 'Enter' ||
        event.key === ' ' ||
        event.key === 'ArrowDown'
      ) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
        break;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        event.preventDefault();
        setActiveIndex(filtered.length - 1);
        break;
      case 'Enter': {
        event.preventDefault();
        const option = filtered[activeIndex];
        if (option) commit(option);
        break;
      }
      case 'Escape':
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        break;
      case 'Tab':
        setOpen(false);
        break;
      default:
        // 未开启搜索时，输入字母快速跳转
        if (!withSearch && event.key.length === 1) {
          const index = options.findIndex((option) =>
            option.label.toLowerCase().startsWith(event.key.toLowerCase()),
          );
          if (index >= 0) setActiveIndex(index);
        }
    }
  };

  return (
    <div
      ref={rootRef}
      className={`lk-select2 ${open ? 'is-open' : ''} ${className ?? ''}`}
    >
      <button
        ref={triggerRef}
        type="button"
        id={id}
        className="lk-select2-trigger"
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
      >
        <span
          className={`lk-select2-value ${selected ? '' : 'is-placeholder'}`}
        >
          {selected ? selected.label : placeholder}
        </span>
        {selected?.hint ? (
          <span className="lk-select2-hint">{selected.hint}</span>
        ) : null}
        <ChevronDownIcon size={14} />
      </button>

      {open ? (
        <div className={`lk-select2-popup ${dropUp ? 'is-up' : ''}`}>
          {withSearch ? (
            <div className="lk-select2-search">
              <input
                ref={searchRef}
                className="lk-select2-search-input"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIndex(0);
                }}
                placeholder="搜索…"
                aria-label="搜索选项"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          ) : null}

          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            tabIndex={-1}
            aria-activedescendant={
              filtered[activeIndex]
                ? `${listboxId}-${filtered[activeIndex].value}`
                : undefined
            }
            className="lk-select2-list"
          >
            {filtered.length === 0 ? (
              <div className="lk-select2-empty">{emptyText}</div>
            ) : (
              filtered.map((option, index) => (
                <div
                  key={option.value}
                  id={`${listboxId}-${option.value}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={option.value === value}
                  aria-disabled={option.disabled}
                  className={[
                    'lk-select2-option',
                    index === activeIndex ? 'is-active' : '',
                    option.value === value ? 'is-selected' : '',
                    option.disabled ? 'is-disabled' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => commit(option)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      commit(option);
                    }
                  }}
                >
                  <span className="lk-select2-option-label">
                    {option.label}
                  </span>
                  {option.hint ? (
                    <span className="lk-select2-option-hint">
                      {option.hint}
                    </span>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};
