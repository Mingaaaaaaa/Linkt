import {
  classifyRecognitionError,
  createVoiceError,
  isVoiceError,
} from '../errors';
import { settlePromise } from '../session';
import type {
  BrowserRecognitionConfig,
  SpeechRecognitionEventLike,
  SpeechRecognitionLike,
  VoiceEngine,
  VoiceEngineCallbacks,
  VoiceEngineContext,
  VoiceEnv,
  VoiceError,
  VoiceStopReason,
  VoiceTranscript,
} from '../types';
import { resolveVoiceContext } from './env';

/**
 * 引擎 1：浏览器原生识别（SpeechRecognition / webkitSpeechRecognition）
 *
 * 特点：
 * - 免费、启动快、自带中间结果（interimResults）
 * - Chrome 系会把音频上传到 Google 服务器识别，Firefox 不支持，
 *   国内浏览器与 Chrome 在受限网络下会报 network / service-not-allowed
 * - 因此可用性检测必须明确告诉用户「为什么不可用 / 有什么限制」
 */

/** 方便测试 / 调用方复用：创建浏览器原生识别引擎 */
export const createBrowserRecognitionEngine = (
  context: VoiceEngineContext = {},
): VoiceEngine<'browser'> => new BrowserRecognitionEngine(context);

class BrowserRecognitionEngine implements VoiceEngine<'browser'> {
  readonly id = 'browser' as const;

  private readonly context: VoiceEngineContext;
  private recognition: SpeechRecognitionLike | null = null;
  private finalText = '';
  private interimText = '';
  private interrupted = false;
  private settled = false;
  private promise: Promise<VoiceTranscript> | null = null;
  private resolve: ((value: VoiceTranscript) => void) | null = null;
  private reject: ((error: VoiceError) => void) | null = null;
  private callbacks: VoiceEngineCallbacks = {};
  /** 已 start 但还没收到 onstart（如 start 在无用户手势时被浏览器忽略） */
  private pendingOnStart: (() => void) | null = null;
  /** stop() 之后收尾用的中间结果回调 */
  private stopInterim: ((text: string) => void) | null = null;

  constructor(context: VoiceEngineContext) {
    this.context = context;
  }

  checkAvailability(_config: BrowserRecognitionConfig, env: VoiceEnv) {
    const ctor = env.SpeechRecognition;
    if (!ctor) {
      return {
        engineId: this.id,
        ok: false,
        state: 'unavailable' as const,
        interim: true,
        reason:
          '当前浏览器不支持语音识别（Firefox 及部分国内浏览器没有该接口）。可以使用最新版 Chrome / Edge / Safari，或改用云端 Whisper',
      };
    }
    if (!env.hasGetUserMedia) {
      return {
        engineId: this.id,
        ok: false,
        state: 'unavailable' as const,
        interim: true,
        reason:
          '当前页面无法访问麦克风：需要 HTTPS 或 localhost，并允许麦克风权限',
      };
    }
    // language 为空时按浏览器默认语言识别，也算可用
    return {
      engineId: this.id,
      ok: true,
      state: 'available' as const,
      interim: true,
      reason: '使用浏览器自带的语音识别',
    };
  }

  async start(
    config: BrowserRecognitionConfig,
    callbacks: VoiceEngineCallbacks,
  ) {
    // 重置上一次的状态（同一个实例可以复用）
    this.release();
    const env = resolveVoiceContext(this.context);
    const ctor = env.getSpeechRecognition();
    if (!ctor) {
      throw createVoiceError('unsupported');
    }
    if (!env.canUseMicrophone()) {
      throw createVoiceError('insecure-context');
    }

    this.callbacks = callbacks;
    if (callbacks.onStart) this.pendingOnStart = callbacks.onStart;
    this.interrupted = false;
    this.settled = false;
    this.finalText = '';
    this.interimText = '';
    this.promise = settlePromise<VoiceTranscript>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });

    const recognition = new ctor();
    recognition.lang = config.language || 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      this.pendingOnStart = null;
      callbacks.onStart?.();
    };
    recognition.onresult = (event) => this.handleResult(event);
    recognition.onerror = (event) => this.handleError(event.error);
    recognition.onend = () => this.handleEnd();
    this.recognition = recognition;

    try {
      recognition.start();
    } catch (error) {
      // InvalidStateError 等同步异常：清理并拒绝，绝不留下悬挂的 Promise
      this.release();
      const normalized = isVoiceError(error)
        ? error
        : createVoiceError('unknown', '无法启动浏览器语音识别', error);
      this.finishReject(normalized);
      throw normalized;
    }
  }

  async stop(
    _reason: VoiceStopReason = 'user',
    onInterim?: (text: string) => void,
  ): Promise<VoiceTranscript> {
    // 浏览器在 stop() 后还会再触发一次 onresult（最后一段），这里把它转交给调用方
    if (onInterim) this.stopInterim = onInterim;
    if (!this.promise) {
      // 已经结束（如浏览器自己 onend 了）：直接返回已有结果
      return this.buildTranscript();
    }
    if (this.recognition && !this.interrupted) {
      // stop() 会让浏览器把当前听到的内容作为 final 结果吐出来，然后触发 onend
      try {
        this.recognition.stop();
      } catch {
        this.handleEnd();
      }
    } else if (!this.recognition) {
      this.handleEnd();
    }
    return this.promise;
  }

  cancel(): void {
    this.interrupted = true;
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // 忽略
      }
    }
    this.handleEnd();
  }

  isActive(): boolean {
    return this.recognition !== null && !this.settled;
  }

  /* -------------------------------------------------------------- 内部 */

  private handleResult(event: SpeechRecognitionEventLike): void {
    const { results } = event;
    if (!results) return;
    let computedInterim = '';
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      const text = result?.[0]?.transcript ?? '';
      if (result?.isFinal) {
        this.finalText += text;
      } else {
        computedInterim += text;
      }
    }
    this.interimText = computedInterim;
    if (computedInterim) {
      const combined = `${this.finalText}${computedInterim}`;
      (this.stopInterim ?? this.callbacks.onInterim)?.(combined);
    }
  }

  private handleError(code: string | undefined): void {
    const error = classifyRecognitionError(code);
    // aborted 是 cancel() 自己引发的，不算错误
    if (error.code === 'aborted' && this.interrupted) return;
    const onError = this.callbacks.onError;
    this.callbacks = {};
    onError?.(error);
    this.finishReject(error);
    // 出错后浏览器通常会自己触发 onend，这里主动 abort 保证资源释放
    try {
      this.recognition?.abort();
    } catch {
      // 忽略
    }
    this.release();
  }

  private handleEnd(): void {
    const wasActive = this.recognition !== null;
    if (!wasActive) return;
    this.release();
    const neverStarted = this.pendingOnStart !== null;
    this.pendingOnStart = null;
    if (this.settled) return;
    if (this.interrupted) {
      this.finishReject(createVoiceError('aborted'));
      return;
    }
    this.callbacks = {};
    if (neverStarted) {
      // 浏览器没真正开始就结束了（例如被页面的滚动/切换打断），明确报错而不是静默
      this.finishReject(
        createVoiceError(
          'recognition',
          '语音识别没有启动成功，请点击麦克风后立即说话',
        ),
      );
      return;
    }
    const text = this.buildTranscript().text;
    if (!text) {
      // 没听到内容：不必弹错误 Toast，但要给交互层一个明确的空结果
      const error = createVoiceError('empty-result');
      this.callbacks.onError?.(error);
      this.finishReject(error);
      return;
    }
    // 有文本：正常结束，结果通过 Promise 交给交互层（onEnd 只用于「自行结束、无结果」）
    this.callbacks = {};
    this.finishResolve();
  }

  private buildTranscript(): VoiceTranscript {
    return {
      engineId: this.id,
      text: `${this.finalText}${this.interimText}`.trim(),
      durationMs: 0,
    };
  }

  private finishResolve(): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve?.(this.buildTranscript());
    this.resolve = null;
    this.reject = null;
  }

  private finishReject(error: VoiceError): void {
    if (this.settled) return;
    this.settled = true;
    this.reject?.(error);
    this.resolve = null;
    this.reject = null;
  }

  /** 解除所有回调引用，避免浏览器对象继续回调已卸载的组件 */
  private release(): void {
    const recognition = this.recognition;
    this.recognition = null;
    this.pendingOnStart = null;
    this.stopInterim = null;
    if (!recognition) return;
    recognition.onstart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  }
}
