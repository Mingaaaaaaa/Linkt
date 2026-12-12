import type React from 'react';

interface TextSectionProps {
  fontSize?: number;
  fontFamily?: string;
  textAlign?: string;
  onFontSizeChange?: (size: number) => void;
  onFontFamilyChange?: (family: string) => void;
  onTextAlignChange?: (align: string) => void;
}

export const TextSection: React.FC<TextSectionProps> = ({
  fontSize = 20,
  fontFamily = 'sans-serif',
  textAlign = 'left',
  onFontSizeChange,
  onFontFamilyChange,
  onTextAlignChange,
}) => {
  const fontSizeOptions = [14, 16, 20, 24, 28, 36];
  const fontFamilyOptions = [
    { value: 'sans-serif', label: '无衬线字体' },
    { value: 'serif', label: '衬线字体' },
    { value: 'monospace', label: '等宽字体' },
  ];
  const textAlignOptions = [
    { value: 'left', label: '左对齐', icon: '⫪' },
    { value: 'center', label: '居中', icon: '☰' },
    { value: 'right', label: '右对齐', icon: '⫫' },
  ];

  const optionClass = (active: boolean) =>
    `style-button ${active ? 'style-button-selected' : 'style-button-unselected'}`;

  return (
    <section className="style-panel-section">
      <div className="style-group">
        <span className="style-group-label">字体大小</span>
        <div className="style-options style-options-wrap">
          {fontSizeOptions.map((size) => (
            <button
              key={size}
              type="button"
              aria-pressed={fontSize === size}
              onClick={() => onFontSizeChange?.(size)}
              className={optionClass(fontSize === size)}
            >
              {size}
            </button>
          ))}
        </div>
      </div>

      <div className="style-group">
        <label className="style-group-label" htmlFor="style-font-family">
          字体
        </label>
        <select
          id="style-font-family"
          value={fontFamily}
          onChange={(e) => onFontFamilyChange?.(e.target.value)}
        >
          {fontFamilyOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      <div className="style-group">
        <span className="style-group-label">文本对齐</span>
        <div className="style-options">
          {textAlignOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-label={option.label}
              aria-pressed={textAlign === option.value}
              onClick={() => onTextAlignChange?.(option.value)}
              className={optionClass(textAlign === option.value)}
            >
              {option.icon}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
};
