import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useCanvasStore } from '../../store';
import { Modal } from '../../ui/Modal';
import { Select } from '../../ui/Select';
import { toast } from '../../ui/Toast';
import type { ThemeMode } from '../../ui/theme';
import {
  LEGACY_DEFAULT_BG,
  resolveCanvasBackground,
  useThemeStore,
} from '../../ui/theme';
import {
  exportToPNG,
  exportToSVG,
  importFromLinkt,
  saveToLinkt,
} from '../utils/exportUtils';
import './MainMenu.css';
import {
  ExportIcon,
  GithubIcon,
  GridIcon,
  ImportIcon,
  MicIcon,
  PaletteIcon,
  SaveIcon,
  ScaleIcon,
  SettingsIcon,
  TrashIcon,
} from './MenuIcons.tsx';

const BACKGROUND_COLORS = [
  '#ffffff',
  '#f1f3f5',
  '#f4f5f7',
  '#fff8e1',
  '#e8f7ec',
  '#e8f1fd',
  '#eef0ff',
  '#f5f0ff',
];

interface MainMenuContentProps {
  onClose: () => void;
  /** 打开全局模型设置 */
  onOpenModelSettings?: () => void;
  /** 打开语音输入设置（与模型设置分开：一个是模型来源，一个是识别方式） */
  onOpenVoiceSettings?: () => void;
  /** 打开快捷键说明 / 自定义 */
  onOpenShortcuts?: () => void;
  showGrid: boolean;
  onToggleGrid: () => void;
  viewBackgroundColor: string;
  onChangeBackgroundColor: (color: string) => void;
}

/** 菜单内容（不包含定位/外部点击逻辑，方便嵌入不同容器） */
export const MainMenuContent: React.FC<MainMenuContentProps> = ({
  onClose,
  onOpenModelSettings,
  onOpenVoiceSettings,
  onOpenShortcuts,
  showGrid,
  onToggleGrid,
  viewBackgroundColor,
  onChangeBackgroundColor,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const showRulers = useCanvasStore((state) => state.showRulers);
  const toggleRulers = useCanvasStore((state) => state.toggleRulers);
  const rulerUnit = useCanvasStore((state) => state.rulerUnit);
  const setRulerUnit = useCanvasStore((state) => state.setRulerUnit);
  const zoom = useCanvasStore((state) => state.zoom);
  const getNonDeletedElements = useCanvasStore(
    (state) => state.getNonDeletedElements,
  );
  const selectedElementIds = useCanvasStore(
    (state) => state.selectedElementIds,
  );
  const scrollX = useCanvasStore((state) => state.scrollX);
  const scrollY = useCanvasStore((state) => state.scrollY);
  const replaceAllElementsWithHistory = useCanvasStore(
    (state) => state.replaceAllElementsWithHistory,
  );
  const setViewBackgroundColor = useCanvasStore(
    (state) => state.setViewBackgroundColor,
  );
  const undo = useCanvasStore((state) => state.undo);
  const clearCanvas = useCanvasStore((state) => state.clearCanvas);

  const themeMode = useThemeStore((state) => state.mode);
  const setThemeMode = useThemeStore((state) => state.setMode);

  const [scaleExpanded, setScaleExpanded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const exportState = {
    // 导出时始终使用具体颜色（未设置时取当前主题底色）
    viewBackgroundColor: resolveCanvasBackground(viewBackgroundColor),
    zoom,
    selectedElementIds,
    scrollX,
    scrollY,
    showGrid: false, // 导出时不显示网格
  };

  const handleExportToPNG = () => {
    const list = getNonDeletedElements();
    if (list.length === 0) {
      toast.info('画布是空的，没有可导出的内容');
      onClose();
      return;
    }
    // 导出始终针对整张画布：显式忽略当前选中，避免只导出选中元素造成困惑
    void exportToPNG({
      elements: list,
      appState: exportState,
      exportWithoutSelection: true,
      exportBackground: true,
      exportPadding: 10,
      exportScale: 2,
    })
      .then(() => toast.success(`已导出 PNG（${list.length} 个元素）`))
      .catch((error) =>
        toast.error(
          `导出 PNG 失败：${error instanceof Error ? error.message : '未知错误'}`,
        ),
      );
    onClose();
  };

  const handleExportToSVG = () => {
    const list = getNonDeletedElements();
    if (list.length === 0) {
      toast.info('画布是空的，没有可导出的内容');
      onClose();
      return;
    }
    void exportToSVG({
      elements: list,
      appState: exportState,
      exportWithoutSelection: true,
      exportBackground: true,
      exportPadding: 10,
    })
      .then(() => toast.success(`已导出 SVG（${list.length} 个元素）`))
      .catch((error) =>
        toast.error(
          `导出 SVG 失败：${error instanceof Error ? error.message : '未知错误'}`,
        ),
      );
    onClose();
  };

  const handleSaveToLinkt = () => {
    const list = getNonDeletedElements();
    void saveToLinkt({
      elements: list,
      appState: { ...exportState, showGrid },
      exportWithoutSelection: true,
      exportBackground: true,
      exportPadding: 10,
      filename: `linkt-canvas-${new Date().toISOString().slice(0, 10)}.linkt`,
    })
      .then(() => toast.success(`已保存到本地（${list.length} 个元素）`))
      .catch((error) =>
        toast.error(
          `保存失败：${error instanceof Error ? error.message : '未知错误'}`,
        ),
      );
    onClose();
  };

  const handleImportFile = () => fileInputRef.current?.click();

  const handleClearConfirmed = () => {
    const removed = getNonDeletedElements().length;
    clearCanvas();
    setConfirmClear(false);
    onClose();
    toast.success(`已清空画布（${removed} 个元素）`, {
      label: '撤销',
      onClick: () => undo(),
    });
  };

  const handleFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;

    try {
      const imported = await importFromLinkt(file);
      if (!imported) {
        toast.error('文件内容为空，未导入任何内容');
        return;
      }
      // 导入是可撤销的操作：先记录当前状态
      replaceAllElementsWithHistory(imported.elements);
      if (imported.appState?.viewBackgroundColor) {
        setViewBackgroundColor(imported.appState.viewBackgroundColor);
      }
      toast.success(
        `已打开「${file.name}」，共 ${imported.elements.length} 个元素`,
        { label: '撤销', onClick: () => undo() },
      );
    } catch (error) {
      toast.error(
        `打开文件失败：${error instanceof Error ? error.message : '文件格式不正确'}`,
      );
    } finally {
      onClose();
    }
  };

  return (
    <div className="lk-menu lk-main-menu" role="menu">
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: 'none' }}
        accept=".linkt"
        onChange={handleFileSelected}
      />

      {/* 外观 */}
      <MenuSection title="外观">
        <MenuRow icon={<PaletteIcon size={16} />} label="画布颜色" expanded>
          <div className="lk-swatches">
            {BACKGROUND_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className="lk-swatch"
                aria-label={`画布颜色 ${color}`}
                aria-pressed={
                  viewBackgroundColor === LEGACY_DEFAULT_BG
                    ? false
                    : color === viewBackgroundColor
                }
                style={{ background: color }}
                onClick={() => onChangeBackgroundColor(color)}
              />
            ))}
          </div>
        </MenuRow>
        <MenuRow
          icon={<GridIcon size={16} />}
          label="显示网格"
          right={
            <Switch
              checked={showGrid}
              onChange={onToggleGrid}
              label="显示网格"
            />
          }
        />
        <MenuRow
          icon={<PaletteIcon size={16} />}
          label="主题"
          expanded
          hint={themeMode === 'system' ? '跟随系统' : undefined}
        >
          <div className="lk-segmented">
            {(
              [
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
                { value: 'system', label: '系统' },
              ] as { value: ThemeMode; label: string }[]
            ).map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={themeMode === item.value}
                className="lk-segmented-item"
                onClick={() => setThemeMode(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </MenuRow>
      </MenuSection>

      <div className="lk-menu-separator" />

      {/* 比例尺 */}
      <MenuSection>
        <MenuRow
          icon={<ScaleIcon size={16} />}
          label="比例尺"
          chevron
          expanded={scaleExpanded}
          onClick={() => setScaleExpanded((v) => !v)}
        >
          <div className="lk-menu-stack">
            <div className="lk-menu-inline">
              <span>显示</span>
              <Switch
                checked={showRulers}
                onChange={toggleRulers}
                label="显示比例尺"
              />
            </div>
            <div className="lk-menu-inline">
              <span>单位</span>
              <div className="lk-menu-select">
                <Select
                  value={rulerUnit}
                  onChange={(value) =>
                    setRulerUnit(value as 'px' | 'cm' | 'mm' | 'in')
                  }
                  disabled={!showRulers}
                  options={[
                    { value: 'px', label: '像素 (px)' },
                    { value: 'cm', label: '厘米 (cm)' },
                    { value: 'mm', label: '毫米 (mm)' },
                    { value: 'in', label: '英寸 (in)' },
                  ]}
                  aria-label="比例尺单位"
                />
              </div>
            </div>
            <div className="lk-menu-hint">
              当前缩放 {Math.round(zoom.value * 100)}%
            </div>
          </div>
        </MenuRow>
      </MenuSection>

      <div className="lk-menu-separator" />

      {/* 文件 */}
      <MenuSection title="文件">
        <MenuRow
          icon={<ImportIcon size={16} />}
          label="打开文件"
          shortcut="Ctrl+O"
          onClick={handleImportFile}
        />
        <MenuRow
          icon={<SaveIcon size={16} />}
          label="保存画板"
          shortcut="Ctrl+S"
          chevron
          expanded={false}
        >
          <div className="lk-menu-stack lk-menu-row">
            <button
              type="button"
              className="lk-btn lk-btn-sm"
              onClick={handleSaveToLinkt}
            >
              保存到本地
            </button>
            <button
              type="button"
              className="lk-btn lk-btn-sm"
              disabled
              title="云同步尚未实现"
            >
              保存到云端
            </button>
          </div>
        </MenuRow>
        <MenuRow
          icon={<TrashIcon size={16} />}
          label="清空画布"
          onClick={() => {
            if (getNonDeletedElements().length === 0) {
              toast.info('画布已经是空的');
              onClose();
              return;
            }
            setConfirmClear(true);
          }}
        />
        <MenuRow
          icon={<ExportIcon size={16} />}
          label="导出图片"
          chevron
          expanded={false}
        >
          <div className="lk-menu-row">
            <button
              type="button"
              className="lk-btn lk-btn-sm"
              onClick={handleExportToPNG}
            >
              导出 PNG
            </button>
            <button
              type="button"
              className="lk-btn lk-btn-sm"
              onClick={handleExportToSVG}
            >
              导出 SVG
            </button>
          </div>
        </MenuRow>
      </MenuSection>

      <div className="lk-menu-separator" />

      <MenuRow
        icon={<SettingsIcon size={16} />}
        label="模型设置"
        onClick={() => {
          onClose();
          onOpenModelSettings?.();
        }}
      />

      <MenuRow
        icon={<MicIcon size={16} />}
        label="语音输入"
        onClick={() => {
          onClose();
          onOpenVoiceSettings?.();
        }}
      />

      <MenuRow
        icon={<SettingsIcon size={16} />}
        label="键盘快捷键"
        shortcut="?"
        onClick={() => {
          onClose();
          onOpenShortcuts?.();
        }}
      />

      <div className="lk-menu-separator" />

      {confirmClear ? (
        <Modal
          open
          onClose={() => setConfirmClear(false)}
          title="清空画布"
          width={420}
          footer={
            <>
              <button
                type="button"
                className="lk-btn"
                onClick={() => setConfirmClear(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="lk-btn lk-btn-danger"
                onClick={handleClearConfirmed}
              >
                清空
              </button>
            </>
          }
        >
          <p style={{ margin: 0, lineHeight: 1.6 }}>
            将移除画布上的全部 {getNonDeletedElements().length}{' '}
            个元素，此操作可以撤销。
          </p>
        </Modal>
      ) : null}

      <MenuRow
        icon={<GithubIcon size={16} />}
        label="GitHub 仓库"
        onClick={() =>
          window.open('https://github.com/Mingaaaaaaa/Linkt', '_blank')
        }
      />
    </div>
  );
};

/* ------------------------------------------------------------------ 子组件 */

const MenuSection: React.FC<{ title?: string; children: React.ReactNode }> = ({
  title,
  children,
}) => (
  <div className="lk-menu-section">
    {title ? <div className="lk-menu-section-title">{title}</div> : null}
    {children}
  </div>
);

interface MenuRowProps {
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  right?: React.ReactNode;
  onClick?: () => void;
  expanded?: boolean;
  chevron?: boolean;
  hint?: string;
  children?: React.ReactNode;
}

/** 一行菜单项；带 children 时为可展开的子菜单 */
const MenuRow: React.FC<MenuRowProps> = ({
  icon,
  label,
  shortcut,
  right,
  onClick,
  expanded,
  chevron,
  hint,
  children,
}) => {
  const [open, setOpen] = useState(false);
  const isAlwaysOpen = expanded === true;
  const isOpen = isAlwaysOpen || open;
  const collapsible = Boolean(chevron || children) && expanded !== true;
  const showChevron = collapsible || chevron;

  const handleClick = () => {
    if (collapsible) setOpen((v) => !v);
    else onClick?.();
  };

  // 用 div + role 而不是 <button>：行内可能有开关等交互元素，按钮不能嵌套按钮
  const interactive = Boolean(collapsible || onClick);

  return (
    <div className="lk-menu-entry">
      <MenuRowSurface
        interactive={interactive}
        onClick={handleClick}
        expanded={showChevron ? isOpen : undefined}
      >
        <span className="lk-menu-icon">{icon}</span>
        <span className="lk-menu-label">{label}</span>
        {hint ? <span className="lk-menu-hint-inline">{hint}</span> : null}
        {shortcut ? <span className="lk-menu-shortcut">{shortcut}</span> : null}
        {right}
        {showChevron ? (
          <svg
            className={`lk-menu-chevron ${isOpen ? 'is-open' : ''}`}
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        ) : null}
      </MenuRowSurface>
      {children && isOpen ? (
        <div className="lk-menu-children">{children}</div>
      ) : null}
    </div>
  );
};

/**
 * 菜单行的外壳：可交互时用 <button>；不可交互（只承载开关等控件）时用静态 div。
 */
const MenuRowSurface: React.FC<{
  interactive: boolean;
  expanded?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ interactive, expanded, onClick, children }) => {
  if (!interactive) {
    return <div className="lk-menu-item is-static">{children}</div>;
  }
  return (
    <button
      type="button"
      className="lk-menu-item"
      aria-expanded={expanded}
      onClick={onClick}
    >
      {children}
    </button>
  );
};

const Switch: React.FC<{
  checked: boolean;
  onChange: () => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    className="lk-switch"
    onClick={(e) => {
      e.stopPropagation();
      onChange();
    }}
  />
);

/* ------------------------------------------------------------------ 下拉定位 */

interface MainMenuProps extends MainMenuContentProps {
  isOpen: boolean;
  anchorEl: HTMLElement | null;
}

/** 悬浮式下拉菜单：相对触发器定位，点击外部关闭 */
export const MainMenu: React.FC<MainMenuProps> = ({
  isOpen,
  anchorEl,
  onClose,
  ...contentProps
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (anchorEl?.contains(target)) return;
      const listId =
        target instanceof Element && target.closest('[role="listbox"]')?.id;
      if (
        listId &&
        menuRef.current?.querySelector(
          `[aria-controls="${CSS.escape(listId)}"]`,
        )
      )
        return;
      onClose();
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, onClose, anchorEl]);

  if (!isOpen) return null;

  const rect = anchorEl?.getBoundingClientRect();
  const top = rect ? rect.bottom + 8 : 64;
  const left = rect ? Math.min(rect.left, window.innerWidth - 300) : 16;

  return (
    <div
      ref={menuRef}
      className="lk-menu-anchor"
      data-lk-overlay-open="true"
      style={{ top, left }}
    >
      <MainMenuContent {...contentProps} onClose={onClose} />
    </div>
  );
};
