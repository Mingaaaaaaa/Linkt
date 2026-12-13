import type React from 'react';
import { useState } from 'react';
import { Modal } from '../../ui/Modal';
import { toast } from '../../ui/Toast';
import {
  DEFAULT_TOOL_KEYS,
  findConflict,
  getToolKeys,
  resetToolKeys,
  saveToolKeys,
  TOOL_LABELS,
} from '../shortcuts';
import type { ToolType } from '../types';
import './ShortcutHelp.css';

interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl';

interface ShortcutItem {
  keys: string[];
  desc: string;
  /** 稳定的行 id（用于 React key） */
  id: string;
}

const GROUPS: { title: string; items: ShortcutItem[] }[] = [
  {
    title: '视图与缩放',
    items: [
      { keys: [MOD, '='], desc: '放大', id: '放大' },
      { keys: [MOD, '−'], desc: '缩小', id: '缩小' },
      { keys: [MOD, '0'], desc: '复位到 100%', id: '复位到 100%' },
      {
        keys: [MOD, '滚轮'],
        desc: '以指针为中心缩放（触控板双指捏合同样可用）',
        id: '以指针为中心缩放（触控板双指捏合同样可用）',
      },
      { keys: ['滚轮'], desc: '上下左右平移画布', id: '上下左右平移画布' },
      {
        keys: ['空格', '拖动'],
        desc: '按住空格拖动画布',
        id: '按住空格拖动画布',
      },
    ],
  },
  {
    title: '工具',
    items: [
      { keys: ['V'], desc: '选择', id: '选择' },
      { keys: ['H'], desc: '平移（抓手）', id: '平移（抓手）' },
      { keys: ['R'], desc: '矩形', id: '矩形' },
      { keys: ['O'], desc: '椭圆', id: '椭圆' },
      { keys: ['L'], desc: '直线', id: '直线' },
      { keys: ['A'], desc: '箭头', id: '箭头' },
      { keys: ['T'], desc: '文本', id: '文本' },
      { keys: ['P'], desc: '自由绘制', id: '自由绘制' },
      { keys: ['E'], desc: '橡皮擦', id: '橡皮擦' },
      { keys: ['I'], desc: '插入图片', id: '插入图片' },
    ],
  },
  {
    title: '编辑',
    items: [
      { keys: [MOD, 'Z'], desc: '撤销', id: '撤销' },
      { keys: [MOD, '⇧', 'Z'], desc: '重做', id: '重做' },
      { keys: [MOD, 'C'], desc: '复制选中元素', id: '复制选中元素' },
      { keys: [MOD, 'V'], desc: '粘贴（含图片）', id: '粘贴（含图片）' },
      { keys: ['Delete'], desc: '删除选中元素', id: '删除选中元素' },
      {
        keys: ['Esc'],
        desc: '取消选择 / 退出当前操作',
        id: '取消选择 / 退出当前操作',
      },
    ],
  },
  {
    title: 'AI 逐帧绘制',
    items: [
      {
        keys: [MOD, 'Enter'],
        desc: '在 AI 对话框中提交',
        id: '在 AI 对话框中提交',
      },
      { keys: ['空格'], desc: '播放中暂停', id: '播放中暂停' },
      { keys: ['→'], desc: '下一步', id: '下一步' },
      { keys: ['Esc'], desc: '结束本次绘制', id: '结束本次绘制' },
    ],
  },
  {
    title: '帮助',
    items: [
      { keys: ['?'], desc: '打开这个快捷键说明', id: '打开这个快捷键说明' },
    ],
  },
];

/** 快捷键说明面板：上半部分可改工具键，下半部分是固定快捷键说明 */
export const ShortcutHelp: React.FC<ShortcutHelpProps> = ({
  open,
  onClose,
}) => {
  const [toolKeys, setToolKeys] =
    useState<Record<ToolType, string>>(getToolKeys);
  /** 正在录制新键的工具 */
  const [recording, setRecording] = useState<ToolType | null>(null);

  const startRecording = (tool: ToolType) => setRecording(tool);

  /** 录制：按下某个键就把它设为该工具的快捷键 */
  const handleKeyDown = (event: React.KeyboardEvent, tool: ToolType) => {
    if (recording !== tool) return;
    event.preventDefault();
    event.stopPropagation();

    if (event.key === 'Escape') {
      setRecording(null);
      return;
    }
    const key = event.key.toLowerCase();
    if (!/^[a-z0-9]$/.test(key)) {
      toast.error('只能用单个字母或数字');
      return;
    }

    const conflict = findConflict(toolKeys, key, tool);
    if (conflict) {
      toast.error(
        `「${key.toUpperCase()}」已被「${TOOL_LABELS[conflict]}」占用`,
      );
      return;
    }

    const next = { ...toolKeys, [tool]: key };
    setToolKeys(next);
    saveToolKeys(next);
    setRecording(null);
    toast.success(`「${TOOL_LABELS[tool]}」已改为 ${key.toUpperCase()}`);
  };

  const handleReset = () => {
    resetToolKeys();
    setToolKeys({ ...DEFAULT_TOOL_KEYS });
    toast.success('已恢复默认快捷键');
  };

  return (
    <Modal open={open} onClose={onClose} title="键盘快捷键" width={720}>
      <div className="lk-shortcuts">
        <section className="lk-shortcut-group">
          <div className="lk-shortcut-title-row">
            <h3 className="lk-shortcut-title">工具快捷键（可修改）</h3>
            <button
              type="button"
              className="lk-btn lk-btn-ghost lk-btn-sm"
              onClick={handleReset}
            >
              恢复默认
            </button>
          </div>
          <ul className="lk-shortcut-list">
            {(Object.keys(toolKeys) as ToolType[]).map((tool) => (
              <li key={tool} className="lk-shortcut-row">
                <span className="lk-shortcut-keys">
                  <button
                    type="button"
                    className={`lk-shortcut-key lk-shortcut-editable ${
                      recording === tool ? 'is-recording' : ''
                    }`}
                    onClick={() => startRecording(tool)}
                    onKeyDown={(e) => handleKeyDown(e, tool)}
                    onBlur={() => setRecording(null)}
                  >
                    {recording === tool
                      ? '按下新键…'
                      : toolKeys[tool].toUpperCase()}
                  </button>
                </span>
                <span className="lk-shortcut-desc">{TOOL_LABELS[tool]}</span>
              </li>
            ))}
          </ul>
          <p className="lk-hint">点一下按键框，然后按下你想用的字母或数字。</p>
        </section>

        {GROUPS.map((group) => (
          <section key={group.title} className="lk-shortcut-group">
            <h3 className="lk-shortcut-title">{group.title}</h3>
            <ul className="lk-shortcut-list">
              {group.items.map((item) => (
                <li
                  key={`${group.title}-${item.id}`}
                  className="lk-shortcut-row"
                >
                  <span className="lk-shortcut-keys">
                    {item.keys.map((key, index) => (
                      <span
                        key={`${item.id}-${key}`}
                        className="lk-shortcut-combo"
                      >
                        {index > 0 ? (
                          <span className="lk-shortcut-plus">+</span>
                        ) : null}
                        <kbd className="lk-shortcut-key">{key}</kbd>
                      </span>
                    ))}
                  </span>
                  <span className="lk-shortcut-desc">{item.desc}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  );
};
