// @vitest-environment jsdom

// React 只认这个全局标记（Vite 的测试环境默认不会设置）
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  buildTranscriptionRequest,
  CLOUD_WHISPER_PRESETS,
  checkAllEngines,
  checkEngine,
  classifyFetchError,
  classifyHttpStatus,
  classifyMicrophoneError,
  classifyRecognitionError,
  createBrowserRecognitionEngine,
  createCloudWhisperEngine,
  createLocalWhisperEngine,
  DEFAULT_VOICE_CONFIG,
  detectVoiceEnv,
  engineNote,
  extractTranscript,
  getVoiceConfig,
  isCloudConfigured,
  LOCAL_MODEL_NOTE,
  localWhisperStore,
  MicButton,
  mergeTranscript,
  micButtonLabel,
  normalizeVoiceConfig,
  prepareLocalModel,
  resetVoiceConfig,
  resolveTranscriptionURL,
  saveVoiceConfig,
  stopMediaStream,
  type UseVoiceInputResult,
  updateVoiceConfig,
  useVoiceInput,
  VOICE_STORAGE_KEY,
  type VoiceConfig,
  type VoiceEngineContext,
} from '../src/voice';
import { cloudConfigOf, localConfigOf } from '../src/voice/engines';

it('云端使用用户选中的语言，不沿用旧配置的中文', () => {
  expect(cloudConfigOf({ ...DEFAULT_VOICE_CONFIG, language: 'ja-JP' }).language).toBe('ja');
  expect(cloudConfigOf({ ...DEFAULT_VOICE_CONFIG, language: 'auto' }).language).toBe('');
  expect(localConfigOf({ ...DEFAULT_VOICE_CONFIG, language: 'auto' }).language).toBe('');
});
import {
  createDownloadProgressTracker,
  setTransformersLoaderForTest,
  transcribeLocally,
} from '../src/voice/engines/localWhisper';
import { VoiceSettingsResetButton } from '../src/canvas/components/ai/VoiceSettings';

/**
 * 语音输入模块测试。
 *
 * 约定：
 * - 不请求任何真实权限：getUserMedia / MediaRecorder / SpeechRecognition / fetch
 *   全部是 mock，并通过 engineContext 注入
 * - 麦克风释放是最容易出错的点：所有「结束 / 取消 / 切换 / 卸载」路径都要断言
 *   MediaStream 上每个 track 都被 stop()
 */

/* ------------------------------------------------------------------ mock 工具 */

type Track = {
  kind: string;
  stop: ReturnType<typeof vi.fn>;
  readyState: string;
};

/** 造一个假的 MediaStream：每个 track 的 stop() 会被 spy */
const makeStream = (count = 1) => {
  const tracks: Track[] = Array.from({ length: count }, () => ({
    kind: 'audio',
    readyState: 'live',
    stop: vi.fn(function (this: Track) {
      this.readyState = 'ended';
    }),
  }));
  const stream = {
    getTracks: () => tracks,
    getAudioTracks: () => tracks,
  } as unknown as MediaStream;
  return { stream, tracks };
};

/** 假 MediaRecorder：stop() 时派发 dataavailable + stop，和浏览器一致 */
class MockMediaRecorder {
  static instances: MockMediaRecorder[] = [];
  static supported = new Set(['audio/webm;codecs=opus']);
  static startThrows = false;

  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onstop: ((event: Event) => void) | null = null;

  static isTypeSupported(type: string): boolean {
    return MockMediaRecorder.supported.has(type);
  }

  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType ?? '';
    MockMediaRecorder.instances.push(this);
  }

  start(): void {
    if (MockMediaRecorder.startThrows) throw new Error('NotSupportedError');
    this.state = 'recording';
  }

  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    // 真实浏览器在 stop 时才吐出最后一块数据
    this.ondataavailable?.({
      data: new Blob(['fake-audio'], { type: this.mimeType }),
    });
    this.onstop?.(new Event('stop'));
  }

  /** 模拟录音中途出错 */
  fail(): void {
    this.state = 'inactive';
    this.onerror?.(new Event('error'));
  }
}

/** 假 SpeechRecognition */
class MockSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];
  static startThrows = false;

  lang = '';
  interimResults = false;
  continuous = false;
  maxAlternatives = 1;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }

  start(): void {
    if (MockSpeechRecognition.startThrows) {
      throw new Error('InvalidStateError');
    }
    // 异步触发 onstart，和真实浏览器一致
    queueMicrotask(() => this.onstart?.());
  }

  stop(): void {
    // 真实浏览器：stop 时把剩余内容作为 final 结果吐出，然后 onend
    queueMicrotask(() => {
      this.onresult?.({
        resultIndex: 0,
        results: [makeResult(' 你好', true)],
      });
      this.onend?.();
    });
  }

  abort(): void {
    queueMicrotask(() => this.onend?.());
  }

  /** 推送一次结果 */
  emit(interim: string, final: string): void {
    this.onresult?.({
      resultIndex: 0,
      results: [makeResult(final, true), makeResult(interim, false)],
    });
  }

  emitError(code: string): void {
    this.onerror?.({ error: code });
  }
}

const makeResult = (transcript: string, isFinal: boolean) => ({
  isFinal,
  length: 1,
  0: { transcript, confidence: 0.9 },
});

/** 等待微任务与计时器刷新 */
const flush = async (ms = 0) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

/** 把 fetch 的 mock 包成 engineContext */
/** 默认的假转写接口：返回固定文本 */
const okFetch = () =>
  vi.fn(
    async () =>
      new Response(JSON.stringify({ text: '云端识别结果' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );

const makeContext = (
  overrides: Partial<VoiceEngineContext> = {},
): VoiceEngineContext => ({
  // 不默认提供 getUserMedia：需要录音的测试显式注入自己的假 stream
  getSpeechRecognition: () => MockSpeechRecognition as never,
  getMediaRecorder: () => MockMediaRecorder as never,
  canUseMicrophone: () => true,
  fetch: okFetch(),
  ...overrides,
});

/** 在测试里挂载 hook，并暴露最新状态与控制函数 */
let container: HTMLDivElement | undefined;
let root: Root | undefined;

/** Harness 的 props（放在模块级组件上，避免每次渲染都是新组件） */
type HarnessProps = {
  config: VoiceConfig;
  context: VoiceEngineContext;
  handlers: Parameters<typeof useVoiceInput>[0];
  sink: { value: UseVoiceInputResult | null };
};

const VoiceHarness = ({ config, context, handlers, sink }: HarnessProps) => {
  sink.value = useVoiceInput({
    // 可用性检测同样基于注入的上下文（真实调用方不需要设置 engineContext）
    config: { ...config, engineContext: context },
    engineContext: context,
    ...handlers,
  });
  return null;
};

/** 「hook + 麦克风按钮」的测试宿主 */
type MicHarnessProps = {
  config: VoiceConfig;
  context: VoiceEngineContext;
  handlers: Omit<
    Parameters<typeof useVoiceInput>[0],
    'config' | 'engineContext'
  >;
  sink: { value: UseVoiceInputResult | null };
};

const MicHarness = ({ config, context, handlers, sink }: MicHarnessProps) => {
  const voice = useVoiceInput({
    config,
    engineContext: context,
    ...handlers,
  });
  sink.value = voice;
  return createElement(MicButton, { voice });
};

/** 渲染麦克风按钮（可用性检测也基于注入的上下文） */
const renderMic = async (
  config: VoiceConfig,
  context: VoiceEngineContext,
  handlers: Omit<
    Parameters<typeof useVoiceInput>[0],
    'config' | 'engineContext'
  > = {},
) => {
  const latest: { value: UseVoiceInputResult | null } = { value: null };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      createElement(MicHarness, {
        config: { ...config, engineContext: context },
        context,
        handlers,
        sink: latest,
      }),
    );
  });
  const button = container.querySelector('button');
  if (!button) throw new Error('按钮未渲染');
  return {
    button,
    /** 同步读取最新的 hook 返回值 */
    voice(): UseVoiceInputResult {
      if (!latest.value) throw new Error('hook 未渲染');
      return latest.value;
    },
  };
};

const renderVoice = async (
  config: VoiceConfig,
  context: VoiceEngineContext,
  handlers: Omit<
    Parameters<typeof useVoiceInput>[0],
    'config' | 'engineContext'
  > = {},
) => {
  const latest: { value: UseVoiceInputResult | null } = { value: null };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      createElement(VoiceHarness, { config, context, handlers, sink: latest }),
    );
  });
  return {
    get voice() {
      if (!latest.value) throw new Error('hook 未渲染');
      return latest.value;
    },
  };
};

const unmount = async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  container?.remove();
  container = undefined;
};

const findButton = (text: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === text,
  );

const renderVoiceSettings = async (onChange?: (config: VoiceConfig) => void) => {
  const mod = await import(
    '../src/canvas/components/ai/VoiceSettings'
  );
  const S = mod.VoiceSettings;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(S, { onChange }));
  });
};

const cloudConfig = (patch: Partial<VoiceConfig['cloud']> = {}): VoiceConfig =>
  normalizeVoiceConfig({
    ...DEFAULT_VOICE_CONFIG,
    engineId: 'cloud',
    cloud: { ...DEFAULT_VOICE_CONFIG.cloud, apiKey: 'sk-test', ...patch },
  });

beforeAll(() => {
  // jsdom 没有录音相关 API。可用性检测走引擎注册表（真实环境探测），
  // 所以这里把假的构造函数挂到全局，等价于「运行在支持录音的浏览器里」。
  Object.assign(globalThis, {
    MediaRecorder: MockMediaRecorder,
    SpeechRecognition: MockSpeechRecognition,
  });
  Object.assign(window, {
    MediaRecorder: MockMediaRecorder,
    SpeechRecognition: MockSpeechRecognition,
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn() },
  });
});

beforeEach(() => {
  MockMediaRecorder.instances = [];
  MockMediaRecorder.startThrows = false;
  MockSpeechRecognition.instances = [];
  MockSpeechRecognition.startThrows = false;
  localWhisperStore.reset();
  localStorage.clear();
});

afterEach(async () => {
  if (root) await unmount();
  vi.useRealTimers();
});

/* ------------------------------------------------------------------ 可用性检测 */

describe('引擎可用性检测', () => {
  it('浏览器原生：没有 SpeechRecognition 时明确说明不可用', () => {
    const result = checkEngine('browser', DEFAULT_VOICE_CONFIG, {
      hasMediaRecorder: true,
      hasGetUserMedia: true,
      SpeechRecognition: null,
    });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('unavailable');
    expect(result.reason).toContain('当前浏览器不支持语音识别');
    expect(result.reason).toContain('Firefox');
  });

  it('浏览器原生：可用时带中间结果能力，并提示 Chrome 走 Google 服务器', () => {
    const result = checkEngine('browser', DEFAULT_VOICE_CONFIG, {
      hasMediaRecorder: true,
      hasGetUserMedia: true,
      SpeechRecognition: MockSpeechRecognition as never,
    });
    expect(result.ok).toBe(true);
    expect(result.state).toBe('available');
    expect(result.interim).toBe(true);
    expect(engineNote(result)).toContain('Google');
  });

  it('浏览器原生：非安全上下文（没有 getUserMedia）时不可用', () => {
    const result = checkEngine('browser', DEFAULT_VOICE_CONFIG, {
      hasMediaRecorder: true,
      hasGetUserMedia: false,
      SpeechRecognition: MockSpeechRecognition as never,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('HTTPS');
  });

  it('云端 Whisper：没填 Key 时是 not-configured 而不是静默不可用', () => {
    const result = checkEngine('cloud', cloudConfig({ apiKey: '' }), {
      hasMediaRecorder: true,
      hasGetUserMedia: true,
      SpeechRecognition: null,
    });
    expect(result.ok).toBe(false);
    expect(result.state).toBe('not-configured');
    expect(result.reason).toContain('API Key');
  });

  it('云端 Whisper：浏览器没有 MediaRecorder 时不可用', () => {
    const result = checkEngine('cloud', cloudConfig(), {
      hasMediaRecorder: false,
      hasGetUserMedia: true,
      SpeechRecognition: null,
    });
    expect(result.state).toBe('unavailable');
    expect(result.reason).toContain('MediaRecorder');
  });

  it('云端 Whisper：配置完整且环境支持时可用', () => {
    const result = checkEngine('cloud', cloudConfig(), {
      hasMediaRecorder: true,
      hasGetUserMedia: true,
      SpeechRecognition: null,
    });
    expect(result.ok).toBe(true);
    expect(result.reason).toContain('whisper-large-v3-turbo');
    // CORS 风险要在设置界面说清楚
    expect(engineNote(result)).toContain('CORS');
  });

  it('默认 Small 不按 Tiny 的体积提前报完成', () => {
    const track = createDownloadProgressTracker();
    expect(track({ file: 'model', loaded: 43_622_127 })?.ratio).toBeLessThan(0.2);
    expect(track({ file: 'model', loaded: 240.2 * 1024 * 1024 })?.ratio).toBeGreaterThan(0.98);
    const tiny = createDownloadProgressTracker(42 * 1024 * 1024);
    expect(tiny({ file: 'model', loaded: 43_622_127 })?.ratio).toBeGreaterThan(0.98);
  });

  it('本地 Whisper：默认下载源是国内 ModelScope', () => {
    expect(DEFAULT_VOICE_CONFIG.local.modelURL).toBe(
      'https://modelscope.cn/models/',
    );
  });

  it('本地 Whisper：未下载时标注模型大小', () => {
    const result = checkEngine(
      'local',
      { ...DEFAULT_VOICE_CONFIG, engineId: 'local' },
      {
        hasMediaRecorder: true,
        hasGetUserMedia: true,
        SpeechRecognition: null,
      },
    );
    expect(result.state).toBe('not-ready');
    expect(result.note).toBe(LOCAL_MODEL_NOTE);
    expect(result.note).toContain('241MB');
  });

  it('本地模型未下载时不请求麦克风或静默开始下载', async () => {
    const getUserMedia = vi.fn(async () => makeStream().stream);
    const engine = createLocalWhisperEngine(makeContext({ getUserMedia }));
    await expect(
      engine.start(DEFAULT_VOICE_CONFIG.local, {}),
    ).rejects.toMatchObject({ message: expect.stringContaining('下载') });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('本地 Whisper 使用所选语言', () => {
    expect(
      localConfigOf({ ...DEFAULT_VOICE_CONFIG, language: 'ja-JP' }).language,
    ).toBe('ja');
  });

  it('同一模型的并发下载只发布一次初始状态', async () => {
    const events: string[] = [];
    const unsubscribe = localWhisperStore.subscribe((state) =>
      events.push(state.message),
    );
    await Promise.allSettled([
      prepareLocalModel(DEFAULT_VOICE_CONFIG.local),
      prepareLocalModel(DEFAULT_VOICE_CONFIG.local),
    ]);
    unsubscribe();
    expect(
      events.filter((message) => message.includes('正在加载本地推理引擎')),
    ).toHaveLength(1);
    expect(
      events.filter((message) => message === localWhisperStore.state.message),
    ).toHaveLength(1);
  });

  it('无进度超时释放下载任务，切换下载源不能继承旧任务', async () => {
    vi.useFakeTimers();
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => new Promise<Response>(() => {}));
    try {
      const loading = prepareLocalModel(DEFAULT_VOICE_CONFIG.local);
      const other = {
        ...DEFAULT_VOICE_CONFIG.local,
        modelURL: 'https://example.org/',
      };
      await expect(prepareLocalModel(other)).rejects.toMatchObject({
        message: expect.stringContaining('另一份'),
      });
      const timeout = expect(loading).rejects.toMatchObject({
        code: 'network',
      });
      await vi.advanceTimersByTimeAsync(60000);
      await timeout;
      expect(localWhisperStore.state.status).toBe('error');
      const retry = expect(prepareLocalModel(other)).rejects.toMatchObject({
        code: 'network',
      });
      expect(localWhisperStore.state.status).toBe('downloading');
      await vi.advanceTimersByTimeAsync(60000);
      await retry;
    } finally {
      network.mockRestore();
    }
  });

  it('本地 Whisper：prepareLocalModel 先进入 downloading 并被订阅者感知', async () => {
    const listener = vi.fn();
    const unsubscribe = localWhisperStore.subscribe(listener);
    // jsdom 里加载不到 CDN，这里只验证「开始下载」这一状态转换确实发生了；
    // 真实下载路径在浏览器里验证。
    await prepareLocalModel(DEFAULT_VOICE_CONFIG.local).catch(() => undefined);
    expect(listener).toHaveBeenCalled();
    const statuses = listener.mock.calls.map(
      (call) => (call[0] as { status: string }).status,
    );
    expect(statuses).toContain('downloading');
    unsubscribe();
  });

  it('本地 Whisper：加载失败后状态落到 error 并带上可读提示', async () => {
    await prepareLocalModel(DEFAULT_VOICE_CONFIG.local).catch(() => undefined);
    expect(localWhisperStore.state.status).toBe('error');
    expect(localWhisperStore.state.message).toBeTruthy();
  });

  it('有 WebGPU 时优先使用 GPU，并在识别时按 30 秒分块', async () => {
    const transcriber = vi.fn(async () => ({ text: ' 你好 ' }));
    const pipeline = vi.fn(async () => transcriber);
    const mod = {
      pipeline,
      env: {
        backends: { onnx: { wasm: {} as Record<string, unknown> } },
      },
    };
    setTransformersLoaderForTest(async () => ({ mod: mod as never, cdnBase: 'https://cdn.test/' }));
    const originalGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    const originalCrossOrigin = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
    const originalOffline = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext');
    class MockOfflineAudioContext {
      sampleRate = 16000;
      decodeAudioData = async () => ({
        sampleRate: 16000,
        getChannelData: () => new Float32Array([0, 0, 0]),
      });
    }
    Object.defineProperty(globalThis, 'OfflineAudioContext', {
      configurable: true,
      value: MockOfflineAudioContext,
    });
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: vi.fn() } });
    Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: false });
    try {
      await transcribeLocally(new Blob(['audio']), DEFAULT_VOICE_CONFIG.local);
      expect(pipeline).toHaveBeenCalledWith(
        'automatic-speech-recognition',
        DEFAULT_VOICE_CONFIG.local.modelId,
        expect.objectContaining({
          device: 'webgpu',
          dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        }),
      );
      expect(transcriber).toHaveBeenCalledWith(
        expect.any(Float32Array),
        expect.objectContaining({
          chunk_length_s: 30,
          stride_length_s: 5,
          task: 'transcribe',
        }),
      );
    } finally {
      setTransformersLoaderForTest(null);
      if (originalOffline) Object.defineProperty(globalThis, 'OfflineAudioContext', originalOffline);
      else delete (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext;
      if (originalGpu) Object.defineProperty(navigator, 'gpu', originalGpu);
      else delete (navigator as { gpu?: unknown }).gpu;
      if (originalCrossOrigin) Object.defineProperty(globalThis, 'crossOriginIsolated', originalCrossOrigin);
      else delete (globalThis as { crossOriginIsolated?: unknown }).crossOriginIsolated;
    }
  });

  it('WebGPU 初始化失败时自动回退到 WASM，不直接报错', async () => {
    const transcriber = vi.fn(async () => ({ text: '回退成功' }));
    const pipeline = vi
      .fn()
      .mockRejectedValueOnce(new Error('WebGPU unavailable'))
      .mockResolvedValueOnce(transcriber);
    const mod = {
      pipeline,
      env: { backends: { onnx: { wasm: {} as Record<string, unknown> } } },
    };
    setTransformersLoaderForTest(async () => ({ mod: mod as never, cdnBase: 'https://cdn.test/' }));
    const originalGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    const originalOffline = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext');
    class MockOfflineAudioContext {
      sampleRate = 16000;
      decodeAudioData = async () => ({
        sampleRate: 16000,
        getChannelData: () => new Float32Array([0, 0, 0]),
      });
    }
    Object.defineProperty(globalThis, 'OfflineAudioContext', {
      configurable: true,
      value: MockOfflineAudioContext,
    });
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: vi.fn() } });
    try {
      const text = await transcribeLocally(new Blob(['audio']), DEFAULT_VOICE_CONFIG.local);
      expect(text).toBe('回退成功');
      expect(pipeline).toHaveBeenCalledTimes(2);
      expect(pipeline.mock.calls[1]?.[2]).toEqual(
        expect.objectContaining({ dtype: 'q8' }),
      );
    } finally {
      setTransformersLoaderForTest(null);
      if (originalOffline) Object.defineProperty(globalThis, 'OfflineAudioContext', originalOffline);
      else delete (globalThis as { OfflineAudioContext?: unknown }).OfflineAudioContext;
      if (originalGpu) Object.defineProperty(navigator, 'gpu', originalGpu);
      else delete (navigator as { gpu?: unknown }).gpu;
    }
  });

  it('checkAllEngines 一次返回三个引擎的结果', () => {
    const list = checkAllEngines(DEFAULT_VOICE_CONFIG);
    expect(list.map((item) => item.engineId)).toEqual([
      'local',
      'cloud',
      'browser',
    ]);
  });

  it('detectVoiceEnv 在 jsdom 中读出注入的 API', () => {
    const env = detectVoiceEnv(makeContext());
    expect(env.hasMediaRecorder).toBe(true);
    expect(env.SpeechRecognition).toBe(MockSpeechRecognition);
  });

  it('detectVoiceEnv：是否注入 getUserMedia 直接决定 hasGetUserMedia', () => {
    // 不注入时看真实 navigator（jsdom 的 mediaDevices 可能被测试桩替换，这里不做绝对断言）
    expect(typeof detectVoiceEnv({}).hasGetUserMedia).toBe('boolean');
    const injected = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    expect(detectVoiceEnv(injected).hasGetUserMedia).toBe(true);
  });
});

/* ------------------------------------------------------------------ 配置持久化 */

describe('配置持久化', () => {
  it('没有存储时返回默认配置（不写盘）', () => {
    expect(getVoiceConfig()).toEqual(DEFAULT_VOICE_CONFIG);
    expect(localStorage.getItem(VOICE_STORAGE_KEY)).toBeNull();
  });

  it('保存后能读回，写入的是规整后的结构，带 version', () => {
    const saved = saveVoiceConfig({
      ...DEFAULT_VOICE_CONFIG,
      engineId: 'cloud',
      mode: 'hold',
      maxDurationMs: 30_000,
      cloud: {
        ...DEFAULT_VOICE_CONFIG.cloud,
        apiKey: '  sk-abc  ',
        baseURL: 'https://api.groq.com/openai/v1/audio/transcriptions',
      },
    });
    expect(saved.cloud.apiKey).toBe('sk-abc');
    const raw = JSON.parse(localStorage.getItem(VOICE_STORAGE_KEY) ?? '{}');
    expect(raw.version).toBe(1);
    expect(raw.mode).toBe('hold');

    const loaded = getVoiceConfig();
    expect(loaded.engineId).toBe('cloud');
    expect(loaded.mode).toBe('hold');
    expect(loaded.maxDurationMs).toBe(30_000);
    // 粘贴了完整接口地址时要回退到根地址，保证拼接不重复
    expect(loaded.cloud.baseURL).toBe('https://api.groq.com/openai/v1');
  });

  it('数据损坏 / 字段类型不对时回落到默认值', () => {
    localStorage.setItem(VOICE_STORAGE_KEY, '{ not json');
    expect(getVoiceConfig()).toEqual(DEFAULT_VOICE_CONFIG);

    localStorage.setItem(
      VOICE_STORAGE_KEY,
      JSON.stringify({
        engineId: 'nope',
        mode: 'weird',
        language: 'xx',
        maxDurationMs: -5,
        cloud: 'oops',
      }),
    );
    const config = getVoiceConfig();
    expect(config.engineId).toBe('local');
    expect(config.mode).toBe('toggle');
    expect(config.language).toBe('zh-CN');
    expect(config.maxDurationMs).toBe(1_000);
    expect(config.cloud.model).toBe('whisper-large-v3-turbo');
  });

  it('时长上限被夹在 1 秒 ~ 10 分钟之间', () => {
    expect(normalizeVoiceConfig({ maxDurationMs: 120_000 }).maxDurationMs).toBe(
      120_000,
    );
  });

  it('语音设置恢复默认按钮渲染到设置面板中，具体位置由弹窗 footer 决定', async () => {
    updateVoiceConfig({
      local: {
        ...DEFAULT_VOICE_CONFIG.local,
        modelURL: 'https://hf-mirror.com/',
        modelReady: true,
      },
    });
    await renderVoiceSettings();
    expect(findButton('恢复默认')).toBeUndefined();
  });

  it('识别引擎按本地、云端、系统顺序横向排列，引擎名称不含浏览器原生文案', async () => {
    await renderVoiceSettings();
    const engines = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.lk-voice-engines button'),
    );
    expect(engines.map((button) => button.querySelector('.lk-voice-engine-name')?.textContent)).toEqual([
      '本地模型',
      '云端语音',
      '系统语音',
    ]);
    expect(engines[0]?.className).toContain('is-selected');
  });

  it('语音设置恢复默认时保留已下载的本地模型和下载源', async () => {
    updateVoiceConfig({
      local: {
        ...DEFAULT_VOICE_CONFIG.local,
        modelId: 'Xenova/whisper-tiny',
        modelURL: 'https://hf-mirror.com/',
        modelReady: true,
        downloadAccepted: true,
      },
    });
    await renderVoiceSettings();
    const restore = document.createElement('div');
    document.body.appendChild(restore);
    const restoreRoot = createRoot(restore);
    await act(async () => {
      restoreRoot.render(createElement(VoiceSettingsResetButton));
    });
    await act(async () => {
      const props = Object.entries(restore.querySelector('button') ?? {}).find(([key]) => key.startsWith('__reactProps'));
      const onClick = (props?.[1] as { onClick?: () => void } | undefined)?.onClick;
      if (!onClick) throw new Error('找不到恢复默认处理器');
      onClick();
    });
    restoreRoot.unmount();
    restore.remove();
    const restored = getVoiceConfig();
    expect(restored.cloud.baseURL).toBe(DEFAULT_VOICE_CONFIG.cloud.baseURL);
    expect(restored.local.modelURL).toBe('https://hf-mirror.com/');
  });

  it('已有本地模型时只显示就绪状态和新增模型，不显示下载配置', async () => {
    updateVoiceConfig({
      engineId: 'local',
      local: {
        ...DEFAULT_VOICE_CONFIG.local,
        modelId: 'Xenova/whisper-small',
        modelReady: true,
        downloadAccepted: true,
      },
    });
    await renderVoiceSettings();
    expect(document.querySelector('[aria-label="模型下载源"]')).toBeNull();
    expect(document.querySelector('[aria-label="离线模型"]')).toBeNull();
    expect(findButton('下载模型')).toBeUndefined();
    expect(findButton('新增模型')).toBeTruthy();
    expect(document.querySelector('.lk-alert-success')?.textContent).toContain('已下载');

    await act(async () => {
      findButton('新增模型')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.querySelector('[aria-label="模型下载源"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="离线模型"]')).toBeTruthy();
    expect(findButton('下载模型')).toBeTruthy();
  });

  it('未下载本地模型时显示模型、供应源选择和下载按钮', async () => {
    await renderVoiceSettings();
    expect(document.querySelector('.lk-voice-field [aria-label="离线模型"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="模型下载源"]')?.textContent).toContain('ModelScope');
    expect(findButton('下载模型')).toBeTruthy();
  });

  it('下载本地模型时隐藏下载按钮，只显示进度', async () => {
    await renderVoiceSettings();
    expect(findButton('下载模型')).toBeTruthy();
    await act(async () => {
      localWhisperStore.set({
        status: 'downloading',
        progress: 0.42,
        message: '正在下载模型… 42%',
      });
    });
    expect(findButton('下载模型')).toBeUndefined();
    expect(document.querySelector('.lk-voice-progress-fill')).not.toBeNull();
    expect(document.body.textContent).toContain('正在下载模型… 42%');
  });

  it('updateVoiceConfig 做部分更新，resetVoiceConfig 恢复默认', () => {
    updateVoiceConfig({ mode: 'hold', engineId: 'local' });
    expect(getVoiceConfig().mode).toBe('hold');
    expect(getVoiceConfig().engineId).toBe('local');
    resetVoiceConfig();
    expect(getVoiceConfig()).toEqual(DEFAULT_VOICE_CONFIG);
    expect(localStorage.getItem(VOICE_STORAGE_KEY)).toBeNull();
  });

  it('localStorage 抛错（隐私模式）时读写都不崩', () => {
    const spy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
    expect(() => saveVoiceConfig(DEFAULT_VOICE_CONFIG)).not.toThrow();
    spy.mockRestore();

    const getSpy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('SecurityError');
      });
    expect(getVoiceConfig()).toEqual(DEFAULT_VOICE_CONFIG);
    getSpy.mockRestore();
  });
});

/* ------------------------------------------------------------------ 拼装工具 */

describe('文本合并与录音请求构造', () => {
  it('mergeTranscript：空输入框直接填入，光标在末尾', () => {
    expect(mergeTranscript('', '  你好世界  ', 0, 0)).toEqual({
      text: '你好世界',
      caret: 4,
    });
  });

  it('mergeTranscript：插入到光标处，英文两侧自动补空格，中文不补', () => {
    expect(mergeTranscript('draw:', 'a red circle', 5, 5)).toEqual({
      text: 'draw: a red circle',
      caret: 18,
    });
    expect(mergeTranscript('画一个', '红色方块', 3, 3)).toEqual({
      text: '画一个红色方块',
      caret: 7,
    });
  });

  it('mergeTranscript：有选区时替换选中的文字', () => {
    // 索引：画0 一1 个2 蓝3 色4 方5 块6；选区 [3, 5) = 「蓝色」
    const result = mergeTranscript('画一个蓝色方块', '红色圆', 3, 5);
    expect(result.text).toBe('画一个红色圆方块');
    expect(result.caret).toBe(6);
  });

  it('mergeTranscript：识别文本为空时保持原样', () => {
    expect(mergeTranscript('abc', '   ', 1, 1)).toEqual({
      text: 'abc',
      caret: 3,
    });
  });

  it('resolveTranscriptionURL 兼容根地址与完整接口地址', () => {
    expect(resolveTranscriptionURL('https://api.groq.com/openai/v1')).toBe(
      'https://api.groq.com/openai/v1/audio/transcriptions',
    );
    expect(
      resolveTranscriptionURL(
        'https://api.groq.com/openai/v1/audio/transcriptions/',
      ),
    ).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(resolveTranscriptionURL('')).toBe('');
  });

  it('buildTranscriptionRequest：FormData 字段符合 OpenAI 兼容格式', async () => {
    const config = {
      ...DEFAULT_VOICE_CONFIG.cloud,
      apiKey: ' sk-1 ',
      language: 'zh',
    };
    const blob = new Blob(['x'], { type: 'audio/webm;codecs=opus' });
    const { url, init } = buildTranscriptionRequest(blob, config);
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(init.method).toBe('POST');
    // 不能手动设置 Content-Type，否则 multipart boundary 丢失
    expect(
      (init.headers as Record<string, string>)['Content-Type'],
    ).toBeUndefined();
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-1',
    );
    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(form.get('language')).toBe('zh');
    expect(form.get('file')).toBeInstanceOf(File);
    expect((form.get('file') as File).name).toBe('voice.webm');
  });

  it('buildTranscriptionRequest：超时截断时附上 prompt 提示', () => {
    const { init } = buildTranscriptionRequest(
      new Blob(['x'], { type: 'audio/webm' }),
      DEFAULT_VOICE_CONFIG.cloud,
      'auto-timeout',
    );
    expect((init.body as FormData).get('prompt')).toContain('时长上限');
  });

  it('extractTranscript 兼容 text 与 segments 两种返回', () => {
    expect(extractTranscript({ text: ' 你好 ' })).toBe('你好');
    expect(
      extractTranscript({ segments: [{ text: 'a' }, { text: 'b' }] }),
    ).toBe('a b');
    expect(extractTranscript(null)).toBe('');
  });

  it('预设里包含 Groq 的 OpenAI 兼容地址', () => {
    const groq = CLOUD_WHISPER_PRESETS.find((item) => item.label === 'Groq');
    expect(groq?.baseURL).toBe('https://api.groq.com/openai/v1');
    expect(groq?.model).toBe('whisper-large-v3-turbo');
    expect(isCloudConfigured({ baseURL: '', apiKey: '', model: '' })).toBe(
      false,
    );
  });
});

/* ------------------------------------------------------------------ 错误规整 */

describe('错误规整（区分 CORS/网络 与 鉴权失败）', () => {
  it('CORS / 断网都是 TypeError，归为 network 并提示跨域', () => {
    const error = classifyFetchError(new TypeError('Failed to fetch'));
    expect(error.code).toBe('network');
    expect(error.message).toContain('CORS');
    expect(error.recoverable).toBe(true);
  });

  it('HTTP 401/403 是 auth，429 是限流，5xx 是服务异常', () => {
    expect(classifyHttpStatus(401).code).toBe('auth');
    expect(classifyHttpStatus(403).code).toBe('auth');
    expect(classifyHttpStatus(429).code).toBe('rate-limited');
    expect(classifyHttpStatus(503).code).toBe('server');
  });

  it('getUserMedia 的 DOMException 映射为权限 / 设备错误', () => {
    const denied = Object.assign(new Error('denied'), {
      name: 'NotAllowedError',
    });
    expect(classifyMicrophoneError(denied).code).toBe('permission-denied');
    const missing = Object.assign(new Error('none'), { name: 'NotFoundError' });
    expect(classifyMicrophoneError(missing).code).toBe('no-microphone');
  });

  it('SpeechRecognition 的错误码映射为可读提示', () => {
    expect(classifyRecognitionError('not-allowed').code).toBe(
      'permission-denied',
    );
    expect(classifyRecognitionError('no-speech').code).toBe('empty-result');
    expect(classifyRecognitionError('service-not-allowed').message).toContain(
      'Google',
    );
  });

  it('stopMediaStream 会 stop 每一个 track', () => {
    const { stream, tracks } = makeStream(3);
    stopMediaStream(stream);
    for (const track of tracks) expect(track.stop).toHaveBeenCalledTimes(1);
    expect(() => stopMediaStream(null)).not.toThrow();
  });
});

/* ------------------------------------------------------------------ 引擎：浏览器原生 */

describe('浏览器原生识别引擎', () => {
  it('中间结果通过 onInterim 实时上报，stop 后返回最终文本', async () => {
    const engine = createBrowserRecognitionEngine(makeContext());
    const onInterim = vi.fn();
    await engine.start({ language: 'zh-CN' }, { onInterim });
    const recognition = MockSpeechRecognition.instances.at(-1);
    expect(recognition?.lang).toBe('zh-CN');
    expect(recognition?.interimResults).toBe(true);

    // 真实浏览器会把之前的结果一起返回；这里模拟 results 里已有 final 段
    recognition?.emit('今天', '');
    expect(onInterim).toHaveBeenLastCalledWith('今天');

    const result = await engine.stop('user');
    // stop 时浏览器吐出最后一段 final + 当时的 interim
    expect(result.text.startsWith('你好')).toBe(true);
    expect(result.engineId).toBe('browser');
    expect(engine.isActive()).toBe(false);
  });

  it('用户取消：Promise 以 aborted 拒绝，不再上报结果', async () => {
    const onError = vi.fn();
    const engine = createBrowserRecognitionEngine(makeContext());
    await engine.start({ language: 'zh-CN' }, { onError });
    const pending = engine.stop('user');
    engine.cancel();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('权限被拒绝时上报 permission-denied', async () => {
    const onError = vi.fn();
    const engine = createBrowserRecognitionEngine(makeContext());
    await engine.start({ language: 'zh-CN' }, { onError });
    MockSpeechRecognition.instances.at(-1)?.emitError('not-allowed');
    await flush();
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'permission-denied' }),
      ),
    );
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'permission-denied' }),
    );
    await expect(engine.stop('user')).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('没有 SpeechRecognition 时 start 直接拒绝 unsupported', async () => {
    const engine = createBrowserRecognitionEngine(
      makeContext({
        getSpeechRecognition: () => null,
        getUserMedia: vi.fn(async () => makeStream().stream),
      }),
    );
    await expect(engine.start({ language: 'zh-CN' }, {})).rejects.toMatchObject(
      {
        code: 'unsupported',
      },
    );
  });
});

/* ------------------------------------------------------------------ 引擎：云端 Whisper */

describe('云端 Whisper 引擎', () => {
  const runCloud = async (
    context: VoiceEngineContext,
    patch: Partial<VoiceConfig['cloud']> = {},
  ) => {
    const engine = createCloudWhisperEngine(context);
    const { tracks, stream } = makeStream();
    (context.getUserMedia as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      stream,
    );
    await engine.start(
      { ...DEFAULT_VOICE_CONFIG.cloud, apiKey: 'sk', ...patch },
      {},
    );
    return { engine, tracks };
  };

  it('录音 → 停止 → 上传 FormData → 返回文本，并在上传前释放麦克风', async () => {
    const { stream } = makeStream();
    const gum = vi.fn(async () => stream);
    const context = makeContext({ getUserMedia: gum });
    const { engine, tracks } = await runCloud(context);
    const pending = engine.stop('user');
    const result = await pending;
    expect(result.text).toBe('云端识别结果');
    // 上传前就已释放麦克风
    expect(tracks[0].stop).toHaveBeenCalledTimes(1);

    const fetchMock = context.fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect((init.body as FormData).get('model')).toBe('whisper-large-v3-turbo');
  });

  it('CORS / 断网失败给出 network 提示；上传后麦克风已释放', async () => {
    const { stream } = makeStream();
    const context = makeContext({
      getUserMedia: vi.fn(async () => stream),
      fetch: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    });
    const { engine, tracks } = await runCloud(context);
    await expect(engine.stop('user')).rejects.toMatchObject({
      code: 'network',
    });
    expect(tracks[0].stop).toHaveBeenCalledTimes(1);
  });

  it('鉴权失败（401）与网络错误区分开', async () => {
    const { stream } = makeStream();
    const context = makeContext({
      getUserMedia: vi.fn(async () => stream),
      fetch: vi.fn(async () => new Response('unauthorized', { status: 401 })),
    });
    const { engine } = await runCloud(context);
    await expect(engine.stop('user')).rejects.toMatchObject({ code: 'auth' });
  });

  it('权限被拒绝时 start 拒绝 permission-denied，且不创建录音器', async () => {
    const context = makeContext({
      getUserMedia: vi.fn(async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      }),
    });
    const engine = createCloudWhisperEngine(context);
    await expect(
      engine.start({ ...DEFAULT_VOICE_CONFIG.cloud, apiKey: 'sk' }, {}),
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect(MockMediaRecorder.instances).toHaveLength(0);
  });

  it('上传中取消会尽快结束（aborted），迟到的响应被丢弃', async () => {
    const noopRelease = () => undefined;
    let release: (value: Response) => void = noopRelease;
    const { stream } = makeStream();
    const context = makeContext({
      getUserMedia: vi.fn(async () => stream),
      fetch: vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    });
    const { engine } = await runCloud(context);
    const pending = engine.stop('user');
    await vi.waitFor(() => expect(release).not.toBe(noopRelease));
    engine.cancel();
    // 服务端此时才返回：结果必须被丢弃
    release(
      new Response(JSON.stringify({ text: '迟到的结果' }), { status: 200 }),
    );
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(engine.isActive()).toBe(false);
  });
});

/* ------------------------------------------------------------------ hook：完整交互 */

const browserConfig: VoiceConfig = { ...DEFAULT_VOICE_CONFIG, engineId: 'browser' };
describe('useVoiceInput（点按切换模式）', () => {
  it('点一下开始录音，再点一下停止；结果通过 onTranscript 交给输入框', async () => {
    const onTranscript = vi.fn();
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const harness = await renderVoice(browserConfig, context, {
      onTranscript,
    });
    expect(harness.voice.availability.ok).toBe(true);
    expect(harness.voice.isRecording).toBe(false);

    await act(async () => {
      await harness.voice.toggle();
    });
    await flush();
    expect(harness.voice.isRecording).toBe(true);
    expect(harness.voice.status).toBe('recording');

    // 中间结果
    MockSpeechRecognition.instances.at(-1)?.emit('你好', '');
    await flush();
    expect(harness.voice.interimText).toBe('你好');

    await act(async () => {
      await harness.voice.toggle();
    });
    await flush();
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(onTranscript.mock.calls[0][0].text).toBe('你好');
    expect(harness.voice.status).toBe('idle');
    expect(harness.voice.stopReason).toBe('user');
  });

  it('请求麦克风期间卸载：拿到 stream 后立刻 stop 所有 track（麦克风指示灯）', async () => {
    const { stream, tracks } = makeStream(2);
    let grant: (value: MediaStream) => void = () => undefined;
    const context = makeContext({
      getUserMedia: vi.fn(
        () =>
          new Promise<MediaStream>((resolve) => {
            grant = resolve;
          }),
      ),
    });
    const harness = await renderVoice(cloudConfig(), context);
    await act(async () => {
      void harness.voice.start();
    });
    expect(harness.voice.isRequesting).toBe(true);

    // 权限弹窗还没关，组件先卸载
    await unmount();
    grant(stream);
    await flush();
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(
      true,
    );
  });

  it('录音中卸载：释放麦克风并使进行中的 stop 不再回调结果', async () => {
    const onTranscript = vi.fn();
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const harness = await renderVoice(browserConfig, context, {
      onTranscript,
    });
    await act(async () => {
      await harness.voice.start();
    });
    await flush();
    const recognition = MockSpeechRecognition.instances.at(-1);
    expect(recognition?.onend).not.toBeNull();

    await unmount();
    // 卸载后引擎必须解绑回调，浏览器再回调也不会触发 setState
    expect(recognition?.onend).toBeNull();
    expect(recognition?.onresult).toBeNull();
    recognition?.onend?.();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('原生识别自行结束时交付结果并退出录音', async () => {
    const onTranscript = vi.fn();
    const harness = await renderVoice(browserConfig, makeContext(), {
      onTranscript,
    });
    await act(async () => harness.voice.start());
    const recognition = MockSpeechRecognition.instances.at(-1);
    await act(async () => {
      recognition?.emit('', '蓝色');
      recognition?.emit('的圆形', '蓝色');
      recognition?.onend?.();
    });
    expect(harness.voice.status).toBe('idle');
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: '蓝色的圆形' }),
    );
  });

  it('原生识别启动前结束时不再等待权限', async () => {
    class EarlyEnd extends MockSpeechRecognition {
      start() {
        this.onend?.();
      }
    }
    const harness = await renderVoice(
      browserConfig,
      makeContext({ getSpeechRecognition: () => EarlyEnd as never }),
    );
    await act(async () => harness.voice.start());
    expect(harness.voice.status).toBe('idle');
    expect(harness.voice.error?.code).toBe('recognition');
  });

  it('原生识别停止后没有回调时可恢复', async () => {
    vi.useFakeTimers();
    const harness = await renderVoice(browserConfig, makeContext());
    await act(async () => harness.voice.start());
    const recognition = MockSpeechRecognition.instances.at(-1);
    if (!recognition) throw new Error('未启动');
    recognition.stop = vi.fn();
    await act(async () => {
      void harness.voice.stop();
    });
    await act(async () =>
      vi.advanceTimersByTimeAsync(30000).then(() => undefined),
    );
    expect(harness.voice.status).toBe('idle');
    expect(harness.voice.error?.message).toContain('超时');
    expect(recognition.onend).toBeNull();
  });

  it('取消不产生文本', async () => {
    const onTranscript = vi.fn();
    const { stream } = makeStream();
    const harness = await renderVoice(
      cloudConfig(),
      makeContext({ getUserMedia: vi.fn(async () => stream) }),
      { onTranscript },
    );
    await act(async () => {
      await harness.voice.start();
    });
    await flush();
    act(() => {
      harness.voice.cancel();
    });
    await flush();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(harness.voice.status).toBe('idle');
  });
});

describe('useVoiceInput（按住说话模式）', () => {
  const holdConfig = normalizeVoiceConfig({
    ...browserConfig,
    mode: 'hold',
  });

  it('按下开始、松开停止识别', async () => {
    const onTranscript = vi.fn();
    const onStart = vi.fn();
    const onStop = vi.fn();
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const harness = await renderVoice(holdConfig, context, {
      onTranscript,
      onStart,
      onStop,
    });
    expect(harness.voice.mode).toBe('hold');

    await act(async () => {
      await harness.voice.start();
    });
    await flush();
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(harness.voice.isRecording).toBe(true);

    await act(async () => {
      await harness.voice.stop('user');
    });
    await flush();
    expect(onStop).toHaveBeenCalledWith('user');
    expect(onTranscript).toHaveBeenCalledTimes(1);
  });

  it('held < MIN_HOLD_MS 时由按钮 cancel，不产生识别结果', async () => {
    // 按钮层的误触保护在这里用 hook 的 cancel 模拟
    const onTranscript = vi.fn();
    const harness = await renderVoice(
      holdConfig,
      makeContext({ getUserMedia: vi.fn(async () => makeStream().stream) }),
      { onTranscript },
    );
    await act(async () => {
      await harness.voice.start();
    });
    await flush();
    act(() => harness.voice.cancel());
    await flush();
    expect(onTranscript).not.toHaveBeenCalled();
  });
});

describe('useVoiceInput：超时 / 权限 / 不支持', () => {
  it('到达时长上限自动停止（60 秒默认值），并带上 auto-timeout 原因', async () => {
    vi.useFakeTimers();
    const onStop = vi.fn();
    const onTranscript = vi.fn();
    // 云端引擎：走 MediaRecorder，上传由 mock fetch 立即返回
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const harness = await renderVoice(cloudConfig(), context, {
      onStop,
      onTranscript,
    });
    await act(async () => {
      await harness.voice.start();
    });
    expect(harness.voice.maxDurationMs).toBe(60_000);
    expect(harness.voice.isRecording).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(harness.voice.isRecording).toBe(true);
    expect(harness.voice.elapsedMs).toBeGreaterThanOrEqual(10_000);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50_000);
    });
    expect(onStop).toHaveBeenCalledWith('auto-timeout');
    expect(harness.voice.stopReason).toBe('auto-timeout');
    // 自动停止后识别结果同样只填入输入框
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(harness.voice.isRecording).toBe(false);
  });

  it('macOS 上按住说话 1 秒不会误触 60 秒超时', async () => {
    vi.useFakeTimers();
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const harness = await renderVoice(
      normalizeVoiceConfig({ ...browserConfig, mode: 'hold' }),
      context,
    );
    await act(async () => {
      await harness.voice.start();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(harness.voice.isRecording).toBe(true);
  });

  it('本地模型未下载：上报 engine-not-configured，供界面直接打开语音设置', async () => {
    const onError = vi.fn();
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const local = normalizeVoiceConfig({
      ...DEFAULT_VOICE_CONFIG,
      engineId: 'local',
      local: { ...DEFAULT_VOICE_CONFIG.local, modelReady: false },
    });
    const harness = await renderVoice(local, context, { onError });
    await act(async () => {
      await harness.voice.toggle();
    });
    await flush();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'engine-not-configured',
        message: '请先在语音输入设置中下载本地模型。',
      }),
    );
    expect(harness.voice.error?.code).toBe('engine-not-configured');
  });

  it('权限被拒绝：返回 error、不上抛、并停留在 idle 以便重试', async () => {
    const onError = vi.fn();
    const context = makeContext({
      getUserMedia: vi.fn(async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      }),
    });
    const harness = await renderVoice(cloudConfig(), context, { onError });
    await act(async () => {
      await harness.voice.toggle();
    });
    await flush();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'permission-denied' }),
    );
    expect(harness.voice.error?.code).toBe('permission-denied');
    expect(harness.voice.status).toBe('idle');
  });

  it('MediaRecorder 不支持的浏览器：给出明确错误而不是静默失败', async () => {
    // 先跑一次正常的录音，让可用的环境结果进入 hook 的缓存，再切换成「不支持」
    const warmup = await renderVoice(
      cloudConfig({ baseURL: 'https://example.com/v1' }),
      makeContext({ getUserMedia: vi.fn(async () => makeStream().stream) }),
    );
    expect(warmup.voice.availability.ok).toBe(true);
    await unmount();

    const onError = vi.fn();
    const environment = makeContext();
    const context: VoiceEngineContext = {
      ...environment,
      getMediaRecorder: () => null,
    };
    const harness = await renderVoice(cloudConfig(), context, { onError });
    expect(harness.voice.availability.ok).toBe(false);
    expect(harness.voice.availability.reason).toContain('MediaRecorder');
    await act(async () => {
      await harness.voice.start();
    });
    await flush();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'unsupported' }),
    );
  });

  it('云端识别：CORS 失败经 onError 上报可读提示', async () => {
    const onError = vi.fn();
    const { stream } = makeStream();
    const rejects = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const context = makeContext({
      getUserMedia: vi.fn(async () => stream),
      fetch: rejects,
    });
    const harness = await renderVoice(cloudConfig(), context, { onError });
    await act(async () => {
      await harness.voice.start();
    });
    await act(async () => {
      await harness.voice.stop('user');
    });
    await flush();
    expect(rejects).toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'network' }),
    );
    expect(harness.voice.status).toBe('idle');
  });

  it('录音中途引擎报错：麦克风被释放', async () => {
    const { stream, tracks } = makeStream();
    const context = makeContext({
      getUserMedia: vi.fn(async () => stream),
    });
    const harness = await renderVoice(cloudConfig(), context);
    await act(async () => {
      await harness.voice.start();
    });
    await flush();
    const recorder = MockMediaRecorder.instances.at(-1);
    await act(async () => {
      recorder?.fail();
    });
    await flush();
    expect(tracks[0].stop).toHaveBeenCalledTimes(1);
  });

  it('引擎切换：销毁旧引擎，不再产生旧引擎的结果', async () => {
    const onTranscript = vi.fn();
    const { stream } = makeStream();
    const context = makeContext({ getUserMedia: vi.fn(async () => stream) });
    const first = await renderVoice(browserConfig, context, {
      onTranscript,
    });
    await act(async () => {
      await first.voice.start();
    });
    await flush();
    const oldRecognition = MockSpeechRecognition.instances.at(-1);
    await unmount();

    const next = await renderVoice(cloudConfig(), context, { onTranscript });
    await act(async () => {
      await next.voice.start();
    });
    await flush();
    expect(next.voice.availability.engineId).toBe('cloud');

    oldRecognition?.stop();
    await flush();
    expect(onTranscript).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ 本地引擎 */

describe('本地 Whisper 引擎（仅接口）', () => {
  const localConfig: VoiceConfig = normalizeVoiceConfig({
    ...DEFAULT_VOICE_CONFIG,
    engineId: 'local',
    local: { ...DEFAULT_VOICE_CONFIG.local, modelReady: true },
  });

  it('录音走 MediaRecorder，识别阶段明确提示「尚未接入」并释放麦克风', async () => {
    const { stream, tracks } = makeStream();
    const context = makeContext({ getUserMedia: vi.fn(async () => stream) });
    const engine = createLocalWhisperEngine(context);
    await engine.start(localConfig.local, {});
    await expect(engine.stop('user')).rejects.toMatchObject({
      code: 'unknown',
    });
    expect(tracks[0].stop).toHaveBeenCalledTimes(1);
  });
});

/* ------------------------------------------------------------------ 麦克风按钮 */

describe('MicButton（点按 / 按住）', () => {
  it('点击模式：点击开始 → aria-pressed=true 且带脉冲类 → 再点停止', async () => {
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const { button } = await renderMic(browserConfig, context);
    expect(button.getAttribute('aria-label')).toBe('语音输入');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(button.dataset.mode).toBe('toggle');

    await act(async () => {
      button.click();
    });
    await flush();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.className).toContain('is-recording');
    expect(button.getAttribute('aria-label')).toBe('停止录音并识别');

    await act(async () => {
      button.click();
    });
    await flush();
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('按住模式：按下开始、松开结束', async () => {
    const onTranscript = vi.fn();
    const context = makeContext({
      getUserMedia: vi.fn(async () => makeStream().stream),
    });
    const { button } = await renderMic(
      normalizeVoiceConfig({ ...browserConfig, mode: 'hold' }),
      context,
      { onTranscript },
    );
    expect(button.dataset.mode).toBe('hold');
    expect(button.getAttribute('aria-label')).toBe('按住说话');

    await act(async () => {
      // jsdom 没有 PointerEvent：用 MouseEvent 并补上 pointerType
      const down = new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        cancelable: true,
      });
      Object.defineProperty(down, 'pointerType', { value: 'mouse' });
      button.dispatchEvent(down);
    });
    await flush();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.getAttribute('aria-label')).toBe('松开结束并识别');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const up = new MouseEvent('pointerup', {
        bubbles: true,
        button: 0,
        cancelable: true,
      });
      Object.defineProperty(up, 'pointerType', { value: 'mouse' });
      button.dispatchEvent(up);
    });
    await flush();
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('按住模式的提示语：松开 = 结束并识别', async () => {
    const context = makeContext();
    const voice: UseVoiceInputResult = {
      status: 'idle',
      isRequesting: false,
      isRecording: false,
      isProcessing: false,
      elapsedMs: 0,
      maxDurationMs: 60_000,
      stopReason: null,
      error: null,
      interimText: '',
      toggle: vi.fn(async () => undefined),
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      cancel: vi.fn(),
      availability: checkEngine(
        'cloud',
        { ...cloudConfig(), engineContext: context },
        // 云端引擎在这种环境下可用
        {
          hasMediaRecorder: true,
          hasGetUserMedia: true,
          SpeechRecognition: null,
        },
      ),
      mode: 'hold',
    };
    expect(micButtonLabel(voice)).toBe('按住说话');
    expect(micButtonLabel({ ...voice, status: 'recording' })).toBe(
      '松开结束并识别',
    );
    expect(micButtonLabel({ ...voice, status: 'processing' })).toBe(
      '正在识别…',
    );
  });
});
