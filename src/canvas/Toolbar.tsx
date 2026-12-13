import type React from 'react';
import { useRef, useState } from 'react';
import type { CollaborationSession } from '../services/CollaborationService';
import { useCanvasStore } from '../store';
import { SparklesIcon } from '../ui/icons';
import {
  CollaborationButton,
  MainMenu,
  Tooltip,
  UndoRedoButtons,
} from './components';
import {
  ArrowIcon,
  EllipseIcon,
  EraserIcon,
  FreeDrawIcon,
  HandIcon,
  ImageIcon,
  LineIcon,
  MenuIcon,
  RectangleIcon,
  SelectionIcon,
  TextIcon,
} from './components/Icons';
import type { ToolType } from './types';
import './Toolbar.css';

interface ToolbarProps {
  onOpenCollaborationDialog?: () => void;
  collaborationSession?: CollaborationSession | null;
  onOpenAIDialog?: () => void;
  /** 主菜单按钮锚点（供画布层渲染菜单） */
  menuAnchor?: (el: HTMLElement | null) => void;
  /** 打开全局模型设置 */
  onOpenModelSettings?: () => void;
  /** 打开语音输入设置 */
  onOpenVoiceSettings?: () => void;
  /** 打开快捷键说明 */
  onOpenShortcuts?: () => void;
  /** 画板切换器（由画布层注入，避免工具栏依赖多画板状态） */
  boardSwitcher?: React.ReactNode;
}

interface ToolDef {
  name: ToolType;
  title: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
}

/** 工具按语义分组，组间用细分隔线隔开 */
const TOOL_GROUPS: { id: string; tools: ToolDef[] }[] = [
  {
    id: 'navigate',
    tools: [
      { name: 'selection', title: '选择 (V)', icon: SelectionIcon },
      { name: 'hand', title: '平移 (H)', icon: HandIcon },
    ],
  },
  {
    id: 'shapes',
    tools: [
      { name: 'rectangle', title: '矩形 (R)', icon: RectangleIcon },
      { name: 'ellipse', title: '椭圆 (O)', icon: EllipseIcon },
      { name: 'line', title: '直线 (L)', icon: LineIcon },
      { name: 'arrow', title: '箭头 (A)', icon: ArrowIcon },
    ],
  },
  {
    id: 'draw',
    tools: [
      { name: 'text', title: '文本 (T)', icon: TextIcon },
      { name: 'freeDraw', title: '自由绘制 (P)', icon: FreeDrawIcon },
      { name: 'image', title: '插入图片 (I)', icon: ImageIcon },
      { name: 'eraser', title: '橡皮擦 (E)', icon: EraserIcon },
    ],
  },
];

export const Toolbar: React.FC<ToolbarProps> = ({
  onOpenCollaborationDialog,
  collaborationSession,
  onOpenAIDialog,
  menuAnchor,
  onOpenModelSettings,
  onOpenVoiceSettings,
  onOpenShortcuts,
  boardSwitcher,
}) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const currentTool = useCanvasStore((state) => state.currentTool);
  const setCurrentTool = useCanvasStore((state) => state.setCurrentTool);
  const showGrid = useCanvasStore((state) => state.showGrid);
  const setShowGrid = useCanvasStore((state) => state.setShowGrid);
  const viewBackgroundColor = useCanvasStore(
    (state) => state.viewBackgroundColor,
  );
  const setViewBackgroundColor = useCanvasStore(
    (state) => state.setViewBackgroundColor,
  );

  const handleToolSelect = (tool: ToolType) => {
    setCurrentTool(tool);

    // 选择图片工具时直接打开文件选择框
    if (tool === 'image' && fileInputRef.current) {
      fileInputRef.current.click();
      setTimeout(() => setCurrentTool('selection'), 100);
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    const reader = new FileReader();

    reader.onload = (event) => {
      if (event.target?.result) {
        document.dispatchEvent(
          new CustomEvent('image-upload', {
            detail: {
              dataURL: event.target.result,
              fileName: file.name,
              fileType: file.type,
            },
          }),
        );
      }
    };

    reader.readAsDataURL(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const [menuAnchorElement, setMenuAnchorElement] =
    useState<HTMLElement | null>(null);

  const toggleMenu = () => {
    setIsMenuOpen((open) => {
      const next = !open;
      if (next) {
        setMenuAnchorElement(menuButtonRef.current);
        menuAnchor?.(menuButtonRef.current);
      }
      return next;
    });
  };

  return (
    <>
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: 'none' }}
        accept="image/*"
        onChange={handleImageUpload}
      />

      <MainMenu
        isOpen={isMenuOpen}
        onClose={() => {
          setIsMenuOpen(false);
          menuAnchor?.(null);
        }}
        anchorEl={menuAnchor ? menuAnchorElement : menuButtonRef.current}
        showGrid={showGrid}
        onToggleGrid={() => setShowGrid(!showGrid)}
        viewBackgroundColor={viewBackgroundColor}
        onChangeBackgroundColor={setViewBackgroundColor}
        onOpenModelSettings={onOpenModelSettings}
        onOpenVoiceSettings={onOpenVoiceSettings}
        onOpenShortcuts={onOpenShortcuts}
      />

      <div className="lk-toolbar lk-toolbar-left">
        <div className="lk-toolbar-pill">
          <Tooltip text="主菜单">
            <button
              ref={menuButtonRef}
              type="button"
              className="lk-icon-btn"
              onClick={toggleMenu}
              aria-label="主菜单"
              aria-expanded={isMenuOpen}
            >
              <MenuIcon size={19} />
            </button>
          </Tooltip>
          <span className="lk-toolbar-divider" />
          <UndoRedoButtons />
        </div>
        {boardSwitcher}
      </div>

      <div className="lk-toolbar lk-toolbar-center">
        <div className="lk-toolbar-pill lk-tool-group">
          {TOOL_GROUPS.map((group, index) => (
            <div key={group.id} className="lk-tool-cluster">
              {index > 0 ? <span className="lk-toolbar-divider" /> : null}
              {group.tools.map((tool) => {
                const Icon = tool.icon;
                const isSelected = currentTool === tool.name;
                return (
                  <Tooltip key={tool.name} text={tool.title}>
                    <button
                      type="button"
                      className="lk-icon-btn"
                      aria-pressed={isSelected}
                      aria-label={tool.title}
                      onClick={() => handleToolSelect(tool.name)}
                    >
                      <Icon size={19} />
                    </button>
                  </Tooltip>
                );
              })}
            </div>
          ))}
          <span className="lk-toolbar-divider" />
          <Tooltip text="AI 助手">
            <button
              type="button"
              className="lk-icon-btn lk-icon-btn-ai"
              onClick={onOpenAIDialog}
              aria-label="AI 助手"
            >
              <SparklesIcon size={19} />
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="lk-toolbar lk-toolbar-right">
        <CollaborationButton
          onOpenDialog={onOpenCollaborationDialog}
          collaborationSession={collaborationSession}
        />
      </div>
    </>
  );
};
