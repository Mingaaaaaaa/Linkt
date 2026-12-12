import type React from 'react';
import { Modal } from '../../ui/Modal';
import './ShortcutHelp.css';

interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl';

const GROUPS: { title: string; items: { keys: string[]; desc: string }[] }[] = [
  {
    title: '视图与缩放',
    items: [
      { keys: [MOD, '='], desc: '放大' },
      { keys: [MOD, '−'], desc: '缩小' },
      { keys: [MOD, '0'], desc: '复位到 100%' },
      {
        keys: [MOD, '滚轮'],
        desc: '以指针为中心缩放（触控板双指捏合同样可用）',
      },
      { keys: ['滚轮'], desc: '上下左右平移画布' },
      { keys: ['空格', '拖动'], desc: '按住空格拖动画布' },
    ],
  },
  {
    title: '工具',
    items: [
      { keys: ['V'], desc: '选择' },
      { keys: ['H'], desc: '平移（抓手）' },
      { keys: ['R'], desc: '矩形' },
      { keys: ['O'], desc: '椭圆' },
      { keys: ['L'], desc: '直线' },
      { keys: ['A'], desc: '箭头' },
      { keys: ['T'], desc: '文本' },
      { keys: ['P'], desc: '自由绘制' },
      { keys: ['E'], desc: '橡皮擦' },
      { keys: ['I'], desc: '插入图片' },
    ],
  },
  {
    title: '编辑',
    items: [
      { keys: [MOD, 'Z'], desc: '撤销' },
      { keys: [MOD, '⇧', 'Z'], desc: '重做' },
      { keys: [MOD, 'C'], desc: '复制选中元素' },
      { keys: [MOD, 'V'], desc: '粘贴（含图片）' },
      { keys: ['Delete'], desc: '删除选中元素' },
      { keys: ['Esc'], desc: '取消选择 / 退出当前操作' },
    ],
  },
  {
    title: 'AI 逐帧绘制',
    items: [
      { keys: [MOD, 'Enter'], desc: '在 AI 对话框中提交' },
      { keys: ['空格'], desc: '播放中暂停' },
      { keys: ['→'], desc: '下一步' },
      { keys: ['Esc'], desc: '结束本次绘制' },
    ],
  },
  {
    title: '帮助',
    items: [{ keys: ['?'], desc: '打开这个快捷键说明' }],
  },
];

/** 快捷键说明面板 */
export const ShortcutHelp: React.FC<ShortcutHelpProps> = ({
  open,
  onClose,
}) => (
  <Modal open={open} onClose={onClose} title="键盘快捷键" width={720}>
    <div className="lk-shortcuts">
      {GROUPS.map((group) => (
        <section key={group.title} className="lk-shortcut-group">
          <h3 className="lk-shortcut-title">{group.title}</h3>
          <ul className="lk-shortcut-list">
            {group.items.map((item) => (
              <li
                key={`${group.title}-${item.desc}`}
                className="lk-shortcut-row"
              >
                <span className="lk-shortcut-keys">
                  {item.keys.map((key, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 键位可能有重复（如两个 Esc），顺序即语义
                    <span key={`${item.desc}-${index}`} className="lk-shortcut-combo">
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
