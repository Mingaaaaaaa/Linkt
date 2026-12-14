import type React from 'react';

interface ColorSectionProps {
  strokeColor?: string;
  backgroundColor?: string;
  hasTextElement?: boolean;
  onStrokeColorChange?: (color: string) => void;
  onBackgroundColorChange?: (color: string) => void;
}

const isValidHexColor = (value?: string): value is string =>
  typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);

export const ColorSection: React.FC<ColorSectionProps> = ({
  strokeColor = '#000000',
  backgroundColor = 'transparent',
  hasTextElement = false,
  onStrokeColorChange,
  onBackgroundColorChange,
}) => {
  const isTransparent = !backgroundColor || backgroundColor === 'transparent';
  const fillInputValue = isValidHexColor(backgroundColor)
    ? backgroundColor
    : '#ffffff';
  const strokeInputValue = isValidHexColor(strokeColor)
    ? strokeColor
    : '#000000';

  return (
    <section className="style-panel-section">
      <div className="style-row">
        <label className="style-row-label" htmlFor="style-stroke-color">
          {hasTextElement ? '文字颜色' : '描边颜色'}
        </label>
        <input
          id="style-stroke-color"
          className="style-color-input"
          type="color"
          value={strokeInputValue}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
            onStrokeColorChange?.(e.target.value)
          }
        />
      </div>

      {!hasTextElement && (
        <div className="style-row">
          <label className="style-row-label" htmlFor="style-fill-color">
            填充颜色
          </label>
          <div className="style-fill-controls">
            <button
              type="button"
              className={`style-transparent-btn ${isTransparent ? 'is-active' : ''}`}
              aria-pressed={isTransparent}
              title="无填充（透明）"
              onClick={() => onBackgroundColorChange?.('transparent')}
            >
              <span className="style-transparent-swatch" aria-hidden="true" />
              <span>无</span>
            </button>
            <input
              id="style-fill-color"
              className={`style-color-input ${isTransparent ? 'is-transparent' : ''}`}
              type="color"
              value={fillInputValue}
              title={
                isTransparent
                  ? '点击选择填充色'
                  : `当前填充色 ${fillInputValue}`
              }
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                onBackgroundColorChange?.(e.target.value)
              }
            />
          </div>
        </div>
      )}
    </section>
  );
};
