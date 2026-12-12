import type React from 'react';
import {
  GridFillIcon,
  SingleLineFillIcon,
  SolidFillIcon,
  StrokeNormalIcon,
  StrokeRoughIcon,
  StrokeSmoothIcon,
} from './Icons';

interface StrokeSectionProps {
  strokeWidth?: number;
  fillStyle?: string;
  roughness?: number;
  onStrokeWidthChange?: (width: number) => void;
  onFillStyleChange?: (style: string) => void;
  onRoughnessChange?: (roughness: number) => void;
}

export const StrokeSection: React.FC<StrokeSectionProps> = ({
  strokeWidth = 1,
  fillStyle = 'solid',
  roughness = 1,
  onStrokeWidthChange,
  onFillStyleChange,
  onRoughnessChange,
}) => {
  const strokeWidthOptions = [1, 2, 4];
  const fillStyleOptions = [
    { value: 'solid', label: '实心', icon: SolidFillIcon },
    { value: 'hachure', label: '平行线', icon: SingleLineFillIcon },
    { value: 'cross-hatch', label: '交叉线', icon: GridFillIcon },
  ];
  const roughnessOptions = [
    { value: 0, label: '光滑', icon: StrokeSmoothIcon },
    { value: 1, label: '正常', icon: StrokeNormalIcon },
    { value: 2, label: '粗糙', icon: StrokeRoughIcon },
  ];

  const optionClass = (active: boolean) =>
    `style-button ${active ? 'style-button-selected' : 'style-button-unselected'}`;

  return (
    <section className="style-panel-section">
      <div className="style-group">
        <span className="style-group-label">填充样式</span>
        <div className="style-options">
          {fillStyleOptions.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.value}
                type="button"
                title={option.label}
                aria-label={option.label}
                aria-pressed={fillStyle === option.value}
                onClick={() => onFillStyleChange?.(option.value)}
                className={optionClass(fillStyle === option.value)}
              >
                <Icon />
              </button>
            );
          })}
        </div>
      </div>

      <div className="style-group">
        <span className="style-group-label">描边宽度</span>
        <div className="style-options">
          {strokeWidthOptions.map((width) => (
            <button
              key={width}
              type="button"
              aria-label={`描边宽度 ${width}`}
              aria-pressed={strokeWidth === width}
              onClick={() => onStrokeWidthChange?.(width)}
              className={optionClass(strokeWidth === width)}
            >
              <span
                className="style-stroke-sample"
                style={{ height: `${width}px` }}
              />
            </button>
          ))}
        </div>
      </div>

      <div className="style-group">
        <span className="style-group-label">线条风格</span>
        <div className="style-options">
          {roughnessOptions.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.value}
                type="button"
                title={option.label}
                aria-label={option.label}
                aria-pressed={roughness === option.value}
                onClick={() => onRoughnessChange?.(option.value)}
                className={optionClass(roughness === option.value)}
              >
                <Icon />
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
};
