/**
 * 语音输入模块入口。
 *
 * 典型用法（接入 AI 对话框的 textarea）：
 *
 * ```tsx
 * const [config, setConfig] = useState(getVoiceConfig);
 * const voice = useVoiceInput({
 *   config,
 *   onTranscript: ({ text }) => {
 *     // 只填入输入框，绝不自动发送
 *     const { text: next, caret } = mergeTranscript(
 *       value, text, textarea.selectionStart, textarea.selectionEnd,
 *     );
 *     onChange(next);
 *     requestAnimationFrame(() => {
 *       textarea.focus();
 *       textarea.setSelectionRange(caret, caret);
 *     });
 *   },
 *   onError: (err) => toast(err.message),
 * });
 *
 * <MicButton voice={voice} />
 * ```
 */

export * from './engines';
export * from './errors';
export * from './format';
export type { MicButtonProps } from './MicButton';
export { MIN_HOLD_MS, MicButton, micButtonLabel } from './MicButton';
export {
  DEFAULT_VOICE_CONFIG,
  getVoiceConfig,
  isEngineConfigured,
  normalizeVoiceConfig,
  resetVoiceConfig,
  saveVoiceConfig,
  updateVoiceConfig,
  VOICE_LANGUAGES,
  VOICE_STORAGE_KEY,
} from './storage';
export * from './types';
export type {
  UseVoiceInputOptions,
  UseVoiceInputResult,
  VoiceInputState,
  VoiceInputStatus,
} from './useVoiceInput';
export { useVoiceInput } from './useVoiceInput';
