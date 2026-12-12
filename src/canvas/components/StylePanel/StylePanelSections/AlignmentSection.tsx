import type React from 'react';

interface AlignmentSectionProps {
  onAlignmentChange?: (alignType: string) => void;
}

export const AlignmentSection: React.FC<AlignmentSectionProps> = ({
  onAlignmentChange,
}) => {
  const alignmentOptions = [
    { value: 'left', icon: '⫪', title: '左对齐' },
    { value: 'center-horizontal', icon: '⟷', title: '水平居中' },
    { value: 'right', icon: '⫫', title: '右对齐' },
    { value: 'top', icon: '⫯', title: '顶部对齐' },
    { value: 'center-vertical', icon: '⟺', title: '垂直居中' },
    { value: 'bottom', icon: '⫰', title: '底部对齐' },
  ];

  return (
    <section className="style-panel-section">
      <div className="style-group">
        <span className="style-group-label">对齐工具</span>
        <div className="style-options style-options-grid">
          {alignmentOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              title={option.title}
              aria-label={option.title}
              onClick={() => onAlignmentChange?.(option.value)}
              className="style-button style-button-unselected"
            >
              {option.icon}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
};
