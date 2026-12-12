import type React from 'react';
import { useEffect, useRef, useState } from 'react';

interface TooltipProps {
  children: React.ReactNode;
  text: string;
  delay?: number;
}

export const Tooltip: React.FC<TooltipProps> = ({
  children,
  text,
  delay = 300, // 默认300ms延迟显示tooltip
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showTooltip = () => {
    timeoutRef.current = setTimeout(() => {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        setPosition({
          x: rect.left + rect.width / 2,
          y: rect.bottom + 10,
        });
        setIsVisible(true);
      }
    }, delay);
  };

  const hideTooltip = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    setIsVisible(false);
  };

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      role="none"
      style={{ display: 'inline-flex' }}
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
      onFocus={showTooltip}
      onBlur={hideTooltip}
    >
      {children}
      {isVisible && (
        <div
          className="lk-tooltip"
          style={{
            left: position.x,
            top: position.y,
            transform: 'translateX(-50%)',
          }}
          role="tooltip"
        >
          {text}
        </div>
      )}
    </div>
  );
};
