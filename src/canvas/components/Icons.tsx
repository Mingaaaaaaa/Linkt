import type React from 'react';

export interface IconProps {
  size?: number;
  color?: string;
  className?: string;
  style?: React.CSSProperties;
}

interface IconBaseProps extends IconProps {
  children: React.ReactNode;
  /** 需要填充的部分（如箭头头部、图片里的太阳） */
  fill?: string;
  strokeWidth?: number;
}

/** 统一图标外壳：24×24 视窗、圆角描边，颜色默认继承 */
const IconBase: React.FC<IconBaseProps> = ({
  size = 24,
  color = 'currentColor',
  className,
  style,
  children,
  strokeWidth = 1.8,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke={color}
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    style={style}
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
);

export const SelectionIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M5 3.5l5.3 14.2a0.6 0.6 0 0 0 1.1 0l2-5.1 5.1-2a0.6 0.6 0 0 0 0-1.1L5.3 3.2a0.4 0.4 0 0 0-.3.3z" />
  </IconBase>
);

export const RectangleIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
  </IconBase>
);

export const DiamondIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}><path d="M12 2.5 21.5 12 12 21.5 2.5 12Z" /></IconBase>
);

export const PolylineIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="m3 17 6-10 6 10 6-10" />
    <circle cx="9" cy="7" r="1.5" fill="currentColor" />
    <circle cx="15" cy="17" r="1.5" fill="currentColor" />
  </IconBase>
);

export const EllipseIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />
  </IconBase>
);

export const LineIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M4.5 19.5l15-15" />
  </IconBase>
);

export const ArrowIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M4.5 19.5l14-14" />
    <path d="M12 5.5h7v7" />
  </IconBase>
);

export const TextIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M5 6.5V5h14v1.5" />
    <path d="M12 5v14" />
    <path d="M9 19h6" />
  </IconBase>
);

export const FreeDrawIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M4 17c2.5 0 2.5-6 5-6s2.5 6 5 6 2.5-4 6-4" />
  </IconBase>
);

export const HandIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M8 12.5V6.5a1.5 1.5 0 0 1 3 0v5" />
    <path d="M11 11V5a1.5 1.5 0 0 1 3 0v6" />
    <path d="M14 11V6.5a1.5 1.5 0 0 1 3 0V14" />
    <path d="M17 9.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a5.5 5.5 0 0 1-4.3-2.1L5 14.6a1.6 1.6 0 0 1 2.5-2l.5.6" />
  </IconBase>
);

export const EraserIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M14.5 4.5l5 5a2 2 0 0 1 0 2.8l-6.2 6.2H8.7l-4.2-4.2a2 2 0 0 1 0-2.8l7.2-7a2 2 0 0 1 2.8 0z" />
    <path d="M8.5 9.5l6 6" />
    <path d="M6 20.5h14" />
  </IconBase>
);

export const UndoIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M9 14L4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </IconBase>
);

export const RedoIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M15 14l5-5-5-5" />
    <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
  </IconBase>
);

export const MenuIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <path d="M4 7h16" />
    <path d="M4 12h16" />
    <path d="M4 17h16" />
  </IconBase>
);

export const ImageIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <circle
      cx="9"
      cy="9.5"
      r="1.6"
      fill={props.color || 'currentColor'}
      stroke="none"
    />
    <path d="M20.5 15.5l-4.8-4.8a1.5 1.5 0 0 0-2.1 0l-7.8 7.8" />
  </IconBase>
);

export const ShareIcon: React.FC<IconProps> = (props) => (
  <IconBase {...props}>
    <circle cx="17.5" cy="5.5" r="2.5" />
    <circle cx="6.5" cy="12" r="2.5" />
    <circle cx="17.5" cy="18.5" r="2.5" />
    <path d="M8.7 10.8l6.5-4M8.7 13.2l6.5 4" />
  </IconBase>
);
