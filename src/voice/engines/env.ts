import type {
  SpeechRecognitionCtor,
  VoiceEngineContext,
  VoiceEnv,
} from '../types';

/**
 * 运行时环境探测：哪些浏览器 API 存在、麦克风是否被允许使用。
 * 所有函数都做了 typeof 保护，在 SSR / 测试环境里不会抛错。
 */

/** 取 window 上的 webkit 前缀识别构造函数 */
const getGlobalSpeechRecognition = (): SpeechRecognitionCtor | null => {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
};

/** 取 MediaRecorder 构造函数（Safari 旧版本没有） */
const getGlobalMediaRecorder = (): typeof MediaRecorder | null => {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { MediaRecorder?: typeof MediaRecorder })
    .MediaRecorder;
  return typeof ctor === 'function' ? ctor : null;
};

/** 默认的 getUserMedia（保留 this 绑定到 navigator.mediaDevices） */
const defaultGetUserMedia = (
  constraints: MediaStreamConstraints,
): Promise<MediaStream> => {
  const devices =
    typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!devices || typeof devices.getUserMedia !== 'function') {
    return Promise.reject(
      Object.assign(new Error('getUserMedia is not supported'), {
        name: 'NotSupportedError',
      }),
    );
  }
  return devices.getUserMedia(constraints);
};

/** 规范化后的运行时上下文：每一项都返回环境对象上的「当前」实现 */
export interface ResolvedVoiceEnv {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  getSpeechRecognition: () => SpeechRecognitionCtor | null;
  getMediaRecorder: () => typeof MediaRecorder | null;
  fetch: typeof fetch;
  canUseMicrophone: () => boolean;
}

/**
 * 麦克风是否可用（权限策略层面）：
 * - 非安全上下文（http 且非 localhost）永远拿不到麦克风
 * - Permissions-Policy: microphone=() 时 getUserMedia 会直接拒绝
 * 这里只做前者的同步判断（不请求权限）。
 */
const defaultCanUseMicrophone = (): boolean => {
  if (typeof window === 'undefined') return false;
  return window.isSecureContext !== false;
};

/**
 * 解析运行时上下文：显式注入优先，否则回落到真实浏览器实现。
 * - getUserMedia 默认每次调用时去 navigator.mediaDevices 上取（不缓存引用）
 * - fetch 默认就是全局 fetch（内部通过 globalThis 调用，便于测试替换）
 */
export const resolveVoiceContext = (
  context: VoiceEngineContext = {},
): ResolvedVoiceEnv => ({
  getUserMedia: (constraints) =>
    context.getUserMedia
      ? context.getUserMedia(constraints)
      : defaultGetUserMedia(constraints),
  getSpeechRecognition:
    context.getSpeechRecognition ?? getGlobalSpeechRecognition,
  getMediaRecorder: context.getMediaRecorder ?? getGlobalMediaRecorder,
  fetch: context.fetch ?? globalFetch,
  canUseMicrophone: context.canUseMicrophone ?? defaultCanUseMicrophone,
});

const globalFetch: typeof fetch = (input, init) => {
  const impl = (globalThis as { fetch?: typeof fetch }).fetch;
  if (typeof impl !== 'function') {
    return Promise.reject(new TypeError('fetch is not available'));
  }
  return impl(input, init);
};

/**
 * 探测当前环境能力（纯同步，不请求权限）。
 * 环境支持 getUserMedia（或注入的实现）即视为可录音；
 * 非安全上下文由引擎 start() 时统一报 insecure-context。
 */
export const detectVoiceEnv = (context: VoiceEngineContext = {}): VoiceEnv => {
  const hasGetUserMedia =
    Boolean(context.getUserMedia) ||
    (typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices) &&
      typeof navigator.mediaDevices.getUserMedia === 'function');
  return {
    hasMediaRecorder: resolveVoiceContext(context).getMediaRecorder() !== null,
    hasGetUserMedia,
    SpeechRecognition: resolveVoiceContext(context).getSpeechRecognition(),
  };
};

/**
 * 停止 MediaStream 的所有 track。
 * 必须逐条 stop()，否则浏览器的麦克风指示灯会一直亮着（只会 release 掉引用）。
 * 同一 stream 重复调用是安全的。
 */
export const stopMediaStream = (
  stream: MediaStream | null | undefined,
): void => {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // 个别浏览器对已结束的 track 再 stop 会抛错，忽略即可
    }
  }
};
