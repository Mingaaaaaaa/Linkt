import type React from 'react';

interface ColorSectionProps {
  strokeColor?: string;
  backgroundColor?: string;
  hasTextElement?: boolean;
  onStrokeColorChange?: (color: string) => void;
  onBackgroundColorChange?: (color: string) => void;
}

export const ColorSection: React.FC<ColorSectionProps> = ({
  strokeColor = '#000000',
  backgroundColor = '#ffffff',
  hasTextElement = false,
  onStrokeColorChange,
  onBackgroundColorChange,
}) => (
  <section className="style-panel-section">
    <div className="style-row">
      <label className="style-row-label" htmlFor="style-stroke-color">
        {hasTextElement ? '文字颜色' : '描边颜色'}
      </label>
      <input
        id="style-stroke-color"
        className="style-color-input"
        type="color"
        value={strokeColor || '#000000'}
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
        <input
          id="style-fill-color"
          className="style-color-input"
          type="color"
          value={backgroundColor || '#ffffff'}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
            onBackgroundColorChange?.(e.target.value)
          }
        />
      </div>
    )}
  </section>
);
