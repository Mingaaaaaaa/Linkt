import type {
  CSSProperties,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
} from 'react';
import { useEffect, useRef } from 'react';
import type { UseVoiceInputResult } from './useVoiceInput';
import './MicButton.css';

/**
 * MicButton：可复用的麦克风按钮。
 *
 * 两种交互模式（由 useVoiceInput 返回的 mode 决定）：
 * - toggle（点一下开始，再点一下停止）：onClick 直接调用 toggle()
 * - hold（按住说话，松开即识别）：pointerdown 开始，pointerup / pointercancel /
 *   pointerleave 结束；用 setPointerCapture 保证指针移出按钮后仍能收到 pointerup
 *
 * 无障碍：
 * - aria-label 随状态变化（「开始语音输入 / 停止录音并识别 / 正在识别…」）
 * - aria-pressed 表示「正在录音」这个开关状态
 * - 键盘：Enter / Space 在 toggle 模式下就是点击；
 *   在 hold 模式下按 Space 开始、松开结束（与 mouse 一致的按压语义）
 */

export interface MicButtonProps {
  /** useVoiceInput 的返回值 */
  voice: UseVoiceInputResult;
  /** 按钮在界面上的尺寸 */
  size?: 'sm' | 'md';
  /** 额外的 className（例如放在输入框工具栏里） */
  className?: string;
  /** 自定义图标（默认内置麦克风图标） */
  children?: ReactNode;
  /** 禁用（例如输入框已经在生成中） */
  disabled?: boolean;
  /** 悬停 / 聚焦时显示的提示语 */
  title?: string;
  style?: CSSProperties;
}

/** 按住模式下的最短录音时长：低于它视为误触（轻点不会启动识别） */
export const MIN_HOLD_MS = 150;

/** 按钮状态 → 提示文案 */
export const micButtonLabel = (voice: UseVoiceInputResult): string => {
  const { status, mode } = voice;
  if (status === 'requesting') return '正在请求麦克风权限…';
  if (status === 'recording') {
    return mode === 'hold' ? '松开结束并识别' : '停止录音并识别';
  }
  if (status === 'processing') return '正在识别…';
  if (status === 'blocked') {
    return `语音输入不可用：${voice.availability.reason}`;
  }
  const base = mode === 'hold' ? '按住说话' : '语音输入';
  if (!voice.availability.ok)
    return `${base}（不可用：${voice.availability.reason}）`;
  return base;
};

const MicrophoneIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path
      d="M12 3.75a3.25 3.25 0 0 0-3.25 3.25v5a3.25 3.25 0 0 0 6.5 0v-5A3.25 3.25 0 0 0 12 3.75Z"
      fill="currentColor"
    />
    <path
      d="M5.75 11.25a.75.75 0 0 1 1.5 0 4.75 4.75 0 0 0 9.5 0 .75.75 0 0 1 1.5 0 6.25 6.25 0 0 1-5.5 6.2v2.05h2.25a.75.75 0 0 1 0 1.5h-6a.75.75 0 0 1 0-1.5h2.25V17.45a6.25 6.25 0 0 1-5.5-6.2Z"
      fill="currentColor"
    />
  </svg>
);

const StopIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" />
  </svg>
);

const SpinnerIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <circle
      cx="12"
      cy="12"
      r="8"
      fill="none"
      stroke="currentColor"
      strokeOpacity="0.25"
      strokeWidth="2.5"
    />
    <path
      d="M20 12a8 8 0 0 0-8-8"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
  </svg>
);

export const MicButton = ({
  voice,
  size = 'md',
  className,
  children,
  disabled = false,
  title,
  style,
}: MicButtonProps) => {
  const {
    status,
    isRecording,
    isRequesting,
    isProcessing,
    mode,
    availability,
    elapsedMs,
    maxDurationMs,
    toggle,
    start,
    stop,
    cancel,
  } = voice;

  /** 按住模式的按压时间戳；null 表示当前没有按住 */
  const pressAtRef = useRef<number | null>(null);
  /** 按住模式：按下后是否真的启动了录音（用于松开时决定 stop 还是 cancel） */
  const startedByHoldRef = useRef(false);
  /** 组件卸载时是否还有按住未松开 */
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  const label = micButtonLabel(voice);

  const handleClick = () => {
    if (disabled) return;
    // 按住模式由 pointer 事件驱动，onClick 只处理键盘（Enter）
    if (mode === 'hold') return;
    void toggle();
  };

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    // 只响应鼠标 / 触摸 / 触控笔的主键；右键等忽略
    if (event.button !== 0 && event.pointerType !== 'touch') return;
    // 键盘触发的 click 不经过 pointerdown
    if (mode === 'hold') {
      event.preventDefault();
      // 按下后即使指针移出按钮，也继续接收 pointerup
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 某些浏览器 / 测试环境没有实现，忽略
      }
      pressAtRef.current = Date.now();
      startedByHoldRef.current = true;
      void start();
      return;
    }
    // 点击模式：行为交给 onClick；这里只阻止 mousedown 抢走输入框焦点，
    // 保证识别结果插回原来的光标位置
    event.preventDefault();
  };

  const endHold = () => {
    if (mode !== 'hold' || pressAtRef.current === null) return;
    const heldMs = Date.now() - pressAtRef.current;
    const shouldStop = startedByHoldRef.current;
    pressAtRef.current = null;
    startedByHoldRef.current = false;
    if (unmountedRef.current) return;
    if (!shouldStop) return;
    if (heldMs < MIN_HOLD_MS) {
      // 误触：不启动识别，直接放弃
      cancel();
      return;
    }
    void stop('user');
  };

  const handlePointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    endHold();
  };

  const handlePointerLeave = (event: PointerEvent<HTMLButtonElement>) => {
    // 按住模式：鼠标 / 触摸离开按钮即视为松开（移动端手指滑出按钮的常见操作）
    // 点击模式：不处理，原有点按不受影响
    if (event.pointerType === 'mouse' || event.pointerType === 'touch') {
      endHold();
    }
  };

  const handlePointerCancel = () => {
    // 系统打断（来电、触摸被浏览器接管）：放弃本次录音
    if (mode === 'hold' && pressAtRef.current !== null) {
      pressAtRef.current = null;
      startedByHoldRef.current = false;
      cancel();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (mode !== 'hold') return;
    if (event.key !== ' ' && event.key !== 'Spacebar') return;
    // 阻止页面滚动；重复触发（长按自动重复）忽略
    event.preventDefault();
    if (event.repeat || disabled) return;
    if (pressAtRef.current !== null) return;
    pressAtRef.current = Date.now();
    startedByHoldRef.current = true;
    void start();
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (mode !== 'hold') return;
    if (event.key !== ' ' && event.key !== 'Spacebar') return;
    event.preventDefault();
    endHold();
  };

  const classes = [
    'lk-mic',
    `lk-mic-${size}`,
    isRecording ? 'is-recording' : '',
    isRequesting ? 'is-requesting' : '',
    isProcessing ? 'is-processing' : '',
    !availability.ok ? 'is-unavailable' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  // 录音进度：到达上限时整圈变红
  const ratio = maxDurationMs > 0 ? Math.min(1, elapsedMs / maxDurationMs) : 0;
  const progressStyle = {
    '--lk-mic-progress': `${Math.round(ratio * 100)}%`,
  } as CSSProperties;

  const icon =
    children ??
    (isRecording ? (
      <StopIcon />
    ) : isProcessing || isRequesting ? (
      <SpinnerIcon />
    ) : (
      <MicrophoneIcon />
    ));

  return (
    <button
      type="button"
      className={classes}
      style={{ ...progressStyle, ...style }}
      disabled={disabled}
      aria-label={label}
      // 录音中 = 开关被按下；其它状态都视为未按下
      aria-pressed={isRecording}
      aria-busy={isProcessing || isRequesting}
      title={title ?? label}
      data-mode={mode}
      data-status={status}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onContextMenu={(event) => {
        // 移动端长按会弹系统菜单，按住说话时要屏蔽
        if (mode === 'hold') event.preventDefault();
      }}
    >
      <span className="lk-mic-icon">{icon}</span>
    </button>
  );
};
