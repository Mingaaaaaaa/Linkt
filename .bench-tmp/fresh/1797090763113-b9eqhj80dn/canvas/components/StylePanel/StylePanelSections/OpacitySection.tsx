import type React from 'react';

interface OpacitySectionProps {
  opacity?: number;
  onOpacityChange?: (opacity: number) => void;
}

export const OpacitySection: React.FC<OpacitySectionProps> = ({
  opacity = 100,
  onOpacityChange,
}) => {
  const opacityValue = opacity !== undefined ? opacity : 100;

  return (
    <section className="style-panel-section">
      <div className="style-group">
        <span className="style-group-label">透明度</span>
        <div className="style-range-row">
          <input
            type="range"
            min="0"
            max="100"
            value={opacityValue}
            aria-label="透明度"
            onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
              onOpacityChange?.(Number.parseInt(e.target.value, 10))
            }
          />
          <span className="style-range-value">{opacityValue}%</span>
        </div>
      </div>
    </section>
  );
};
