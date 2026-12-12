import type React from 'react';

export interface IconProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
}

/**
 * 统一的描边图标组件：24×24 视窗、currentColor 描边，
 * 颜色默认继承父级，可用 color 覆盖。
 */
const SvgBase: React.FC<IconProps & { children: React.ReactNode }> = ({
  size = 20,
  color,
  strokeWidth = 1.8,
  children,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke={color || 'currentColor'}
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
);

/**
 * 基于同一外壳创建图标组件。
 * 返回的是普通渲染函数而非“函数内定义的组件”，避免每次调用都产生新的组件类型。
 */
export const createIcon = (paths: React.ReactNode): React.FC<IconProps> => {
  const icon = (props: IconProps) => <SvgBase {...props}>{paths}</SvgBase>;
  return icon;
};

export const SunIcon = createIcon(
  <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </>,
);

export const MoonIcon = createIcon(
  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />,
);

export const MonitorIcon = createIcon(
  <>
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </>,
);

export const SparklesIcon = createIcon(
  <>
    <path d="M12 3l1.9 4.6L18.5 9.5 13.9 11.4 12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
    <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
  </>,
);

export const CloseIcon = createIcon(<path d="M18 6L6 18M6 6l12 12" />);

export const PlayIcon = createIcon(
  <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" />,
);

export const PauseIcon = createIcon(
  <>
    <rect x="6" y="4" width="4" height="16" rx="1" />
    <rect x="14" y="4" width="4" height="16" rx="1" />
  </>,
);

export const StopIcon = createIcon(
  <rect x="5" y="5" width="14" height="14" rx="2" />,
);

export const StepForwardIcon = createIcon(
  <>
    <path d="M5 4.5v15a1 1 0 0 0 1.5.86l10-7.5a1 1 0 0 0 0-1.72l-10-7.5A1 1 0 0 0 5 4.5z" />
    <path d="M19 5v14" />
  </>,
);

export const Undo2Icon = createIcon(
  <>
    <path d="M9 14L4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </>,
);

export const CheckIcon = createIcon(<path d="M20 6L9 17l-5-5" />);

export const ChevronDownIcon = createIcon(<path d="M6 9l6 6 6-6" />);

/**
 * 画板：两张叠放的卡片。
 * 后卡片完整描边（只保留被前卡遮挡之外的轮廓），前卡片压在上面，
 * 整体在 24×24 视窗内居中，缩放后重心稳定。
 */
export const BoardIcon = createIcon(
  <>
    <rect x="3" y="8" width="13" height="13" rx="2.5" />
    <path d="M7 8V6a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
  </>,
);

/** 重命名 / 编辑：居中居中的铅笔 */
export const PencilIcon = createIcon(
  <>
    <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17z" />
    <path d="M13.5 5.5l5 5" />
    <path d="M4 20h16" />
  </>,
);

/** 复制 */
export const CopyIcon = createIcon(
  <>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </>,
);

/** 删除 */
export const TrashIcon = createIcon(
  <>
    <path d="M4 7h16" />
    <path d="M9 7V4.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V7" />
    <path d="M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.4h7a1.5 1.5 0 0 0 1.5-1.4L18 7" />
  </>,
);

/** 新建 / 添加 */
export const PlusIcon = createIcon(<path d="M12 5v14M5 12h14" />);

export const SpinnerIcon: React.FC<IconProps> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <circle
      cx="12"
      cy="12"
      r="9"
      stroke="currentColor"
      strokeOpacity="0.2"
      strokeWidth="3"
    />
    <path
      d="M21 12a9 9 0 0 0-9-9"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
    />
  </svg>
);
