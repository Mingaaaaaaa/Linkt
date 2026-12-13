import type React from 'react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/**
 * 找到最近的「会裁剪子元素的」祖先（模态框的 body 区）。
 * 弹层的可用高度要以它为界，否则会溢出对话框外。
 */
const findScrollBoundary = (
  start: HTMLElement | null,
): { top: number; bottom: number } | null => {
  // 弹层 portal 到 body，从 DOM 祖先找不回对话框；直接用 [role=dialog]。
  // 边界取对话框本身，这样下拉不会飞出用户看到的那个方框。
  const dialog =
    start?.closest('[role="dialog"]') ??
    document.querySelector('[role="dialog"]');
  if (dialog) {
    const rect = dialog.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  }
  return null;
};

/** 单次渲染的行数上限，避免超大模型列表拖垮渲染 */
const MAX_RENDERED_ROWS = 120;

import { createPortal } from 'react-dom';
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

export interface SelectGroup {
  /** 分组标题（不可选中，仅作视觉分隔） */
  group: string;
  options: SelectOption[];
}

/** 展开后的选项：分组标题或真正可选的选项 */
type Row =
  | { kind: 'header'; key: string; label: string }
  | {
      kind: 'option';
      key: string;
      option: SelectOption /** 所属分组 */;
      group?: string;
    }
  | { kind: 'custom'; key: string; option: SelectOption };

interface SelectProps {
  value: string;
  options?: SelectOption[];
  /** 分组选项：与 options 互斥使用 */
  groups?: SelectGroup[];
  onChange: (value: string) => void;
  /** 值不在选项里时显示的文字 */
  displayValue?: string;
  placeholder?: string;
  disabled?: boolean;
  /** 搜索框，选项较多时建议开启 */
  searchable?: boolean;
  /** 下拉打开时回调（用于按需刷新数据） */
  onOpen?: () => void;
  /**
   * 自定义值兜底：搜索没有匹配项时，允许把输入内容作为新值提交。
   * 返回文案代表开启，返回 null 表示不提供。
   */
  customOption?: (query: string) => string | null;
  /** 找不到匹配项时的文案 */
  emptyText?: string;
  id?: string;
  className?: string;
  'aria-label'?: string;
}

/** 选项数量超过该值时自动开启搜索 */
const AUTO_SEARCH_THRESHOLD = 10;

/**
 * 自定义下拉选择框：支持键盘操作、搜索、分组、自定义值、自动上下翻转。
 * 替代浏览器原生 <select>，视觉与设计系统一致。
 */
export const Select: React.FC<SelectProps> = ({
  value,
  options,
  groups,
  onChange,
  displayValue,
  placeholder = '请选择',
  disabled = false,
  searchable,
  onOpen,
  customOption,
  emptyText = '没有匹配项',
  id,
  className,
  'aria-label': ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [dropUp, setDropUp] = useState(false);
  /** 弹层用 fixed 定位渲染到 body，避免被 overflow 容器裁剪 */
  const [anchor, setAnchor] = useState<{
    left: number;
    top: number;
    bottom: number;
    width: number;
    /** 展开方向上的可用高度，用于限制弹层不超出视口 */
    maxHeight: number;
  } | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxId = useId();

  // 拍平为行列表；有分组时每组的标题始终显示（不参与筛选与键盘导航）
  const allOptions = useMemo(
    () => (groups ? groups.flatMap((g) => g.options) : (options ?? [])),
    [groups, options],
  );
  const withSearch = searchable ?? allOptions.length > AUTO_SEARCH_THRESHOLD;
  const selected = allOptions.find((option) => option.value === value);

  const rows = useMemo<Row[]>(() => {
    const lower = query.trim().toLowerCase();
    const matches = (option: SelectOption) =>
      !lower || `${option.label} ${option.value}`.toLowerCase().includes(lower);

    const result: Row[] = [];
    if (groups) {
      for (const group of groups) {
        const hits = group.options.filter(matches);
        if (hits.length === 0) continue;
        result.push({
          kind: 'header',
          key: `h:${group.group}`,
          label: group.group,
        });
        for (const option of hits) {
          result.push({
            kind: 'option',
            key: `o:${option.value}`,
            option,
            group: group.group,
          });
        }
      }
    } else {
      for (const option of allOptions.filter(matches)) {
        result.push({ kind: 'option', key: `o:${option.value}`, option });
      }
    }

    // 选项极多时（例如 OpenRouter 有 400+ 模型）只渲染前若干条：
    // 一次性生成上千个 DOM 节点会拖慢渲染、并让截图/合成卡住。
    // 搜索框本来就是筛选入口，超出部分提示用户继续输入即可。
    if (result.length > MAX_RENDERED_ROWS) {
      const trimmed = result.slice(0, MAX_RENDERED_ROWS);
      trimmed.push({
        kind: 'header',
        key: 'h:more',
        label: `还有 ${result.length - MAX_RENDERED_ROWS} 项，输入关键词继续筛选`,
      });
      return trimmed;
    }

    // 没有匹配项且允许自定义：把输入本身作为可提交的新值
    if (result.length === 0 && customOption) {
      const label = customOption(query.trim());
      if (label) {
        result.push({
          kind: 'custom',
          key: 'custom',
          option: { value: query.trim(), label },
        });
      }
    }
    return result;
  }, [groups, allOptions, query, customOption]);

  // 只有可选行能被键盘选中
  const optionIndexes = rows
    .map((row, index) =>
      row.kind === 'option' || row.kind === 'custom' ? index : -1,
    )
    .filter((index) => index >= 0);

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
      const target = event.target as Node;
      // 弹层现在挂在 body 下，点它内部不算"外部"
      if (popupRef.current?.contains(target)) return;
      if (!rootRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // 打开时决定展开方向，并聚焦搜索框 / 选中项
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开时定位一次，之后由搜索逻辑更新高亮
  useLayoutEffect(() => {
    if (!open) return;
    const rect = (
      triggerRef.current ?? rootRef.current
    )?.getBoundingClientRect();
    if (rect) {
      const MARGIN = 12;
      // 限制在最近的滚动容器内（模态框），否则弹层会飞出对话框。
      const boundary = findScrollBoundary(triggerRef.current);
      const limitBottom = boundary ? boundary.bottom : window.innerHeight;
      const limitTop = boundary ? boundary.top : 0;
      const spaceBelow = limitBottom - rect.bottom - MARGIN;
      const spaceAbove = rect.top - limitTop - MARGIN;
      // 下方放不下「舒适高度」就向上展开：向上空间更大、或者下方连最小高度都不够。
      const COMFORT = 320;
      const MIN_HEIGHT = 180;
      const up =
        (spaceBelow < COMFORT && spaceAbove > spaceBelow) ||
        spaceBelow < MIN_HEIGHT;
      setDropUp(up);
      setAnchor({
        left: rect.left,
        top: rect.bottom + 6,
        bottom: window.innerHeight - rect.top + 6,
        width: rect.width,
        // 至少留 180px，宁可超出一点也不要缩成一条缝
        maxHeight: Math.max(180, up ? spaceAbove : spaceBelow),
      });
    }
    const index = rows.findIndex(
      (row) => row.kind === 'option' && row.option.value === value,
    );
    setActiveIndex(index >= 0 ? index : (optionIndexes[0] ?? -1));
    if (withSearch) searchRef.current?.focus();
  }, [open]);

  // 让高亮项保持在可视区
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const list = listRef.current;
    const row = rows[activeIndex];
    if (!row) return;
    const item = list?.querySelector<HTMLElement>(
      `[data-row-key="${CSS.escape(row.key)}"]`,
    );
    item?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, rows]);

  const commit = (option: SelectOption) => {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  /** 在可选行之间移动（跳过分组标题） */
  const move = (from: number, step: 1 | -1) => {
    const position = optionIndexes.indexOf(from);
    const nextPosition =
      position < 0
        ? 0
        : Math.min(optionIndexes.length - 1, Math.max(0, position + step));
    const next = optionIndexes[nextPosition];
    if (next !== undefined) setActiveIndex(next);
  };

  const handleQueryChange = (next: string) => {
    setQuery(next);
    // 筛选后重新高亮第一个可选行
    const lower = next.trim().toLowerCase();
    const visible = rows;
    const first = visible.findIndex(
      (row) =>
        (row.kind === 'option' || row.kind === 'custom') &&
        (row.kind === 'custom' ||
          !lower ||
          `${row.option.label} ${row.option.value}`
            .toLowerCase()
            .includes(lower)),
    );
    setActiveIndex(first);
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
        openPopup();
      }
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(activeIndex, 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        move(activeIndex, -1);
        break;
      case 'Home':
        event.preventDefault();
        if (optionIndexes[0] !== undefined) setActiveIndex(optionIndexes[0]);
        break;
      case 'End':
        event.preventDefault();
        setActiveIndex(optionIndexes[optionIndexes.length - 1] ?? -1);
        break;
      case 'Enter': {
        event.preventDefault();
        const row = rows[activeIndex];
        if (row && (row.kind === 'option' || row.kind === 'custom')) {
          commit(row.option);
        }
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
          const index = rows.findIndex(
            (row) =>
              row.kind === 'option' &&
              row.option.label
                .toLowerCase()
                .startsWith(event.key.toLowerCase()),
          );
          if (index >= 0) setActiveIndex(index);
        }
    }
  };

  const openPopup = () => {
    if (open) return;
    setOpen(true);
    // 打开时才拉数据，避免无谓请求
    onOpen?.();
  };

  const renderRow = (row: Row, index: number) => {
    if (row.kind === 'header') {
      return (
        <div
          key={row.key}
          className="lk-select2-group"
          role="presentation"
          data-row-key={row.key}
        >
          {row.label}
        </div>
      );
    }
    const { option } = row;
    return (
      <div
        key={row.key}
        data-row-key={row.key}
        id={`${listboxId}-${row.key}`}
        role="option"
        tabIndex={-1}
        aria-selected={option.value === value}
        aria-disabled={option.disabled}
        className={[
          'lk-select2-option',
          row.kind === 'custom' ? 'is-custom' : '',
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
        <span className="lk-select2-option-label">{option.label}</span>
        {option.hint ? (
          <span className="lk-select2-option-hint">{option.hint}</span>
        ) : null}
      </div>
    );
  };

  const activeRow = rows[activeIndex];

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
        onClick={() => (open ? setOpen(false) : openPopup())}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
      >
        <span
          className={`lk-select2-value ${selected || displayValue ? '' : 'is-placeholder'}`}
        >
          {selected ? selected.label : (displayValue ?? placeholder)}
        </span>
        {selected?.hint ? (
          <span className="lk-select2-hint">{selected.hint}</span>
        ) : null}
        <ChevronDownIcon size={14} />
      </button>

      {open && anchor
        ? createPortal(
            <div
              ref={popupRef}
              className={`lk-select2-popup lk-select2-popup-fixed ${
                dropUp ? 'is-up' : ''
              }`}
              style={{
                left: anchor.left,
                width: anchor.width,
                maxHeight: anchor.maxHeight,
                ...(dropUp ? { bottom: anchor.bottom } : { top: anchor.top }),
              }}
            >
              {withSearch ? (
                <div className="lk-select2-search">
                  <input
                    ref={searchRef}
                    className="lk-select2-search-input"
                    value={query}
                    onChange={(e) => handleQueryChange(e.target.value)}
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
                  activeRow && activeRow.kind !== 'header'
                    ? `${listboxId}-${activeRow.key}`
                    : undefined
                }
                className={`lk-select2-list ${rows.length <= 3 ? 'is-short' : ''}`}
                onKeyDown={handleKeyDown}
              >
                {rows.length === 0 ? (
                  <div className="lk-select2-empty">{emptyText}</div>
                ) : (
                  rows.map(renderRow)
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
};
