import type { VoiceError, VoiceErrorCode } from './types';

/**
 * 语音模块的错误规整。
 * 目标：任何底层错误（DOMException、fetch 异常、HTTP 状态）都变成
 * 一个带 code + 中文说明的 VoiceError，界面据此给出可操作的提示，
 * 而不是 `SpeechRecognition error occurred` 这种看不懂的原文。
 */

/** 每个错误码的默认说明 + 是否值得重试 */
const ERROR_META: Record<
  VoiceErrorCode,
  { message: string; recoverable: boolean }
> = {
  'permission-denied': {
    message:
      '麦克风权限被拒绝。请在浏览器地址栏左侧的站点设置里允许麦克风，然后重试',
    recoverable: true,
  },
  'no-microphone': {
    message: '没有找到可用的麦克风，请检查设备是否已连接',
    recoverable: true,
  },
  'insecure-context': {
    message: '录音需要 HTTPS 或 localhost 环境，当前页面无法访问麦克风',
    recoverable: false,
  },
  unsupported: {
    message: '当前浏览器不支持录音，请使用最新版 Chrome / Edge / Safari',
    recoverable: false,
  },
  'engine-not-configured': {
    message: '语音引擎尚未配置完整，请先在设置里填写地址和 API Key',
    recoverable: false,
  },
  network: {
    message:
      '无法连接语音服务：网络不通，或服务端未允许浏览器跨域访问（CORS）。可换浏览器原生识别或填写支持 CORS 的服务地址后重试',
    recoverable: true,
  },
  auth: {
    message: 'API Key 无效或没有权限，请检查 Key 是否正确、是否开通了语音模型',
    recoverable: false,
  },
  'rate-limited': {
    message: '请求过于频繁或额度不足，请稍后再试',
    recoverable: true,
  },
  server: {
    message: '语音服务暂时异常，请稍后重试',
    recoverable: true,
  },
  'empty-result': {
    message: '没有识别到语音内容，请靠近麦克风后重试',
    recoverable: true,
  },
  recognition: {
    message: '语音识别失败，请重试',
    recoverable: true,
  },
  aborted: {
    message: '已取消录音',
    recoverable: false,
  },
  unknown: {
    message: '语音输入失败，请重试',
    recoverable: true,
  },
};

/** 浏览器原生识别（SpeechRecognitionErrorEvent.error）的已知值 */
const RECOGNITION_ERROR_CODES = [
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'no-speech',
  'network',
  'aborted',
  'language-not-supported',
] as const;

type RecognitionErrorCode = (typeof RECOGNITION_ERROR_CODES)[number];

const isRecognitionErrorCode = (value: string): value is RecognitionErrorCode =>
  (RECOGNITION_ERROR_CODES as readonly string[]).includes(value);

/** 用错误码 + 可选的自定义说明构造 VoiceError */
export const createVoiceError = (
  code: VoiceErrorCode,
  override?: string,
  cause?: unknown,
): VoiceError => {
  const meta = ERROR_META[code];
  return {
    code,
    message: override?.trim() || meta.message,
    recoverable: meta.recoverable,
    cause,
  };
};

/** 判断一个值是否已经是 VoiceError（避免二次包装丢掉 code） */
export const isVoiceError = (value: unknown): value is VoiceError => {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<VoiceError>;
  return (
    typeof record.code === 'string' &&
    record.code in ERROR_META &&
    typeof record.message === 'string'
  );
};

/**
 * 把 getUserMedia / MediaRecorder 等麦克风相关错误规整为 VoiceError。
 * 规则：
 * - NotAllowedError / SecurityError → permission-denied（SecurityError 在非安全上下文也会出现）
 * - NotFoundError / DevicesNotFoundError / OverconstrainedError → no-microphone
 * - NotReadableError / TrackStartError → no-microphone（设备被占用）
 * - 其他（含浏览器不支持）→ unsupported
 */
export const classifyMicrophoneError = (error: unknown): VoiceError => {
  if (isVoiceError(error)) return error;
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const raw = error instanceof Error ? error.message : String(error ?? '');

  // jsdom / 部分浏览器抛的是普通 Error('Not implemented')
  if (/not implemented|not supported|is not a function/i.test(raw)) {
    return createVoiceError('unsupported', undefined, error);
  }
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return createVoiceError('permission-denied', undefined, error);
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
    case 'NotReadableError':
    case 'TrackStartError':
      return createVoiceError('no-microphone', undefined, error);
    default:
      return createVoiceError('unsupported', undefined, error);
  }
};

/** 把 SpeechRecognition 的错误码翻译成 VoiceError */
export const classifyRecognitionError = (
  code: string | undefined,
): VoiceError => {
  const normalized = (code ?? '').toLowerCase();
  if (!isRecognitionErrorCode(normalized)) {
    return createVoiceError('unknown');
  }
  switch (normalized) {
    case 'not-allowed':
    case 'service-not-allowed':
      // service-not-allowed 不一定是权限问题：Chrome 在国内访问不到识别服务时也会报这个
      return normalized === 'service-not-allowed'
        ? createVoiceError(
            'recognition',
            '浏览器自带的识别服务不可用：Chrome 会把音频发送到 Google 服务器，网络受限时请改用云端 Whisper',
          )
        : createVoiceError('permission-denied');
    case 'audio-capture':
      return createVoiceError('no-microphone');
    case 'no-speech':
      return createVoiceError(
        'empty-result',
        '没有听到声音，请靠近麦克风后重试',
      );
    case 'network':
      return createVoiceError(
        'network',
        '浏览器自带的识别服务网络出错，请检查网络或改用云端 Whisper',
      );
    case 'aborted':
      return createVoiceError('aborted');
    case 'language-not-supported':
      return createVoiceError(
        'recognition',
        '当前语言不被浏览器识别服务支持，请更换识别语言',
      );
    default:
      return createVoiceError('unknown');
  }
};

/** 把 HTTP 状态码翻译成 VoiceError（区分鉴权失败与限流 / 服务异常） */
export const classifyHttpStatus = (status: number): VoiceError => {
  if (status === 401 || status === 403) return createVoiceError('auth');
  if (status === 429) return createVoiceError('rate-limited');
  if (status >= 500) return createVoiceError('server');
  if (status === 404) {
    return createVoiceError(
      'engine-not-configured',
      '接口地址或模型名不正确：请确认地址形如 https://api.groq.com/openai/v1，且填写了可用的语音模型',
    );
  }
  if (status >= 400) {
    return createVoiceError(
      'unknown',
      `语音服务返回了错误（HTTP ${status}），请检查请求参数`,
    );
  }
  return createVoiceError('unknown');
};

/**
 * 把 fetch 抛出的异常翻译为 VoiceError。
 * 浏览器对 CORS 失败与断网都只给出笼统的 TypeError('Failed to fetch')，
 * 无法在 JS 里区分，所以统一归为 network，并在文案里同时提到两种可能。
 */
export const classifyFetchError = (error: unknown): VoiceError => {
  if (isVoiceError(error)) return error;
  if (
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  ) {
    return createVoiceError('aborted');
  }
  return createVoiceError('network', undefined, error);
};
