import { useEffect, useRef, useState } from 'react';
import { createRandomId } from '../ElementUtils';
import { toolForKey } from '../shortcuts';
import type { ExcalidrawElement, ToolType } from '../types';

interface CopyableElement extends ExcalidrawElement {
  _offsetX: number;
  _offsetY: number;
}

interface KeyboardShortcutsProps {
  onDraftKey?: (event: KeyboardEvent) => boolean;
  selectedElementIds: Record<string, boolean>;
  deleteElement: (id: string) => void;
  setSelectedElementIds: (ids: Record<string, boolean>) => void;
  editingText: boolean;
  isSpacePressed: boolean;
  setIsSpacePressed: (pressed: boolean) => void;
  currentTool?: string;
  setCurrentTool?: (tool: ToolType) => void;
  undo?: () => void;
  redo?: () => void;
  // 添加获取元素和添加元素的函数
  getElements?: () => readonly ExcalidrawElement[];
  addElement?: (element: ExcalidrawElement) => void;
  // 获取画布坐标转换信息
  getCanvasCoordinates?: (
    clientX: number,
    clientY: number,
  ) => { x: number; y: number };
  // AI 逐帧绘制会话拦截器：返回 true 表示本次撤销已由 AI 会话处理
  onAiUndo?: () => boolean;
  onAiRedo?: () => boolean;
  // Escape 时优先取消 AI 绘制会话
  onAiEscape?: () => boolean;
  // 缩放：支持 Ctrl/⌘ + = / - / 0
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
  // 打开快捷键说明
  onShowShortcuts?: () => void;
}

export const useKeyboardShortcuts = ({
  onDraftKey,
  selectedElementIds,
  deleteElement,
  setSelectedElementIds,
  editingText,
  isSpacePressed,
  setIsSpacePressed,
  currentTool,
  setCurrentTool,
  undo,
  redo,
  getElements,
  addElement,
  getCanvasCoordinates,
  onAiUndo,
  onAiRedo,
  onAiEscape,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onShowShortcuts,
}: KeyboardShortcutsProps) => {
  // 用于存储复制的元素
  const [copiedElements, setCopiedElements] = useState<CopyableElement[]>([]);
  // 监听鼠标移动以记录最新位置
  const mousePositionRef = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const trackMousePosition = (e: MouseEvent) => {
      mousePositionRef.current = { x: e.clientX, y: e.clientY };
    };

    window.addEventListener('mousemove', trackMousePosition);
    return () => {
      window.removeEventListener('mousemove', trackMousePosition);
    };
  }, []);
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 如果正在编辑文本，则不处理键盘事件
      if (editingText) {
        return;
      }
      // 模态框打开或焦点位于输入框/文本域/下拉框时，放行原生输入，不触发画布快捷键
      if (document.querySelector('[data-lk-modal-open="true"]')) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (onDraftKey?.(e)) {
        e.preventDefault();
        return;
      }

      // 处理空格键按下
      if (e.key === ' ' && !isSpacePressed) {
        setIsSpacePressed(true);
        e.preventDefault(); // 防止页面滚动
      }

      // 处理撤销操作 (Ctrl+Z / Command+Z)
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey && undo) {
        e.preventDefault();
        // 正在逐帧绘制时，撤销 = 撤回整次 AI 绘制
        if (onAiUndo?.()) return;
        undo();
        return;
      }

      // 处理重做操作 (Ctrl+Shift+Z / Command+Shift+Z 或 Ctrl+Y / Command+Y)
      if (
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'z') ||
        ((e.ctrlKey || e.metaKey) && e.key === 'y')
      ) {
        e.preventDefault();
        if (!e.shiftKey && onAiRedo?.()) return;
        if (redo) redo();
        return;
      }

      // 复制功能 (Ctrl+C / Command+C)
      if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
        e.preventDefault();
        copySelection();
        return;
      }

      // 剪切功能 (Ctrl+X / Command+X)：复制后删除
      if ((e.ctrlKey || e.metaKey) && e.key === 'x') {
        e.preventDefault();
        if (Object.keys(selectedElementIds).length === 0) return;
        copySelection();
        for (const elementId of Object.keys(selectedElementIds)) {
          deleteElement(elementId);
        }
        setSelectedElementIds({});
        return;
      }

      // 粘贴功能 (Ctrl+V / Command+V)
      if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
        e.preventDefault();

        // 先检查剪贴板是否有图片数据
        if (navigator.clipboard?.read) {
          navigator.clipboard
            .read()
            .then((clipboardItems) => {
              // 处理所有clipboardItems
              const imagePromises = clipboardItems.map((item) => {
                // 查找图片类型
                if (item.types.some((type) => type.startsWith('image/'))) {
                  return item
                    .getType('image/png')
                    .then((blob) => {
                      // 读取blob数据
                      const reader = new FileReader();
                      return new Promise<string>((resolve) => {
                        reader.onload = () => {
                          if (reader.result) {
                            resolve(reader.result as string);
                          }
                        };
                        reader.readAsDataURL(blob);
                      });
                    })
                    .catch(() => {
                      // 尝试JPEG格式
                      return item
                        .getType('image/jpeg')
                        .then((blob) => {
                          const reader = new FileReader();
                          return new Promise<string>((resolve) => {
                            reader.onload = () => {
                              if (reader.result) {
                                resolve(reader.result as string);
                              }
                            };
                            reader.readAsDataURL(blob);
                          });
                        })
                        .catch(() => null);
                    });
                }
                return Promise.resolve(null);
              });

              // 处理所有Promise
              Promise.all(imagePromises)
                .then((results) => {
                  // 筛选出有效的数据URL
                  const imageDataURL = results.find(
                    (result) => result !== null,
                  );

                  if (imageDataURL) {
                    // 获取鼠标在画布上的坐标
                    let position: { x: number; y: number } | undefined;
                    if (getCanvasCoordinates) {
                      position = getCanvasCoordinates(
                        mousePositionRef.current.x,
                        mousePositionRef.current.y,
                      );
                    }

                    // 触发图片粘贴事件，并传递鼠标位置
                    const pasteEvent = new CustomEvent('image-paste', {
                      detail: {
                        dataURL: imageDataURL,
                        fileType: 'image/png',
                        fileName: `pasted-image-${new Date().toISOString().slice(0, 10)}`,
                        position: position, // 添加位置信息
                      },
                    });
                    document.dispatchEvent(pasteEvent);
                    return; // 如果处理了图片，就不处理复制的元素
                  }

                  // 如果没有图片，则处理复制的元素
                  pasteElements();
                })
                .catch((error) => {
                  console.error('Error accessing clipboard:', error);
                  // 失败时退回到处理复制的元素
                  pasteElements();
                });
            })
            .catch((error) => {
              console.error('Error reading clipboard:', error);
              // 如果读取失败，仍然粘贴已复制的元素
              pasteElements();
            });
        } else {
          // 如果不支持clipboard API，直接粘贴已复制的元素
          pasteElements();
        }
        return;
      }

      // 如果按下 Delete 或 Backspace 键，且有选中的元素，则删除元素
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        Object.keys(selectedElementIds).length > 0
      ) {
        // 防止在输入框中按下删除键时触发
        if (
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement
        ) {
          return;
        }

        // 删除所有选中的元素
        Object.keys(selectedElementIds).forEach((elementId) => {
          deleteElement(elementId);
        });

        // 清空选中状态
        setSelectedElementIds({});
      }

      // 输入框内、快捷键录制中或模态弹窗内不响应单键快捷键
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      const inField =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        Boolean(targetEl?.isContentEditable) ||
        Boolean(
          targetEl?.closest('[data-lk-recording="true"], [role="dialog"]'),
        );

      const cmdKey = e.ctrlKey || e.metaKey;

      // ---- 缩放：Ctrl/⌘ + = / + 放大，- 缩小，0 复位
      if (cmdKey && !e.shiftKey && (e.key === '=' || e.key === '+')) {
        if (onZoomIn) {
          e.preventDefault();
          onZoomIn();
          return;
        }
      }
      if (cmdKey && (e.key === '-' || e.key === '_')) {
        if (onZoomOut) {
          e.preventDefault();
          onZoomOut();
          return;
        }
      }
      if (cmdKey && e.key === '0') {
        if (onZoomReset) {
          e.preventDefault();
          onZoomReset();
          return;
        }
      }

      // ---- 快捷键说明：?
      if (e.key === '?' && !cmdKey && !inField) {
        e.preventDefault();
        onShowShortcuts?.();
        return;
      }

      // ---- 工具快捷键（与工具栏提示一致）
      if (!cmdKey && !e.altKey && !inField && setCurrentTool) {
        // 工具快捷键可配置（见 src/canvas/shortcuts.ts）
        const tool = toolForKey(e.key);
        if (tool) {
          e.preventDefault();
          setCurrentTool(tool);
          return;
        }
      }

      // 添加ESC键处理逻辑
      if (e.key === 'Escape') {
        if (!editingText && onAiEscape && onAiEscape()) {
          return;
        }
        if (!editingText && setCurrentTool && currentTool !== 'selection') {
          setCurrentTool('selection');
        }
      }
    };

    // 复制选中元素的辅助函数（供复制与剪切共用）
    const copySelection = () => {
      if (Object.keys(selectedElementIds).length === 0 || !getElements) return;
      const elements = getElements();
      const selectedElements = elements.filter(
        (element) => selectedElementIds[element.id],
      );
      if (selectedElements.length === 0) return;

      // 深拷贝选中的元素，并记录相对位置
      const minX = Math.min(...selectedElements.map((el) => el.x));
      const minY = Math.min(...selectedElements.map((el) => el.y));
      setCopiedElements(
        selectedElements.map((el) => ({
          ...(JSON.parse(JSON.stringify(el)) as ExcalidrawElement),
          _offsetX: el.x - minX,
          _offsetY: el.y - minY,
        })),
      );
    };

    // 粘贴元素的辅助函数
    const pasteElements = () => {
      if (copiedElements.length > 0 && addElement && getCanvasCoordinates) {
        // 获取鼠标在画布上的坐标
        const { x: canvasX, y: canvasY } = getCanvasCoordinates(
          mousePositionRef.current.x,
          mousePositionRef.current.y,
        );

        // 创建新选择集合，用于存储新元素的ID
        const newSelectedIds: Record<string, boolean> = {};

        // 为每个复制的元素创建新副本，放置在鼠标位置
        copiedElements.forEach((element) => {
          const newId = createRandomId(); // 获取新ID的函数
          const newElement = {
            ...element,
            id: newId,
            x: canvasX + element._offsetX,
            y: canvasY + element._offsetY,
            // 重置版本信息
            version: 1,
            lastModified: Date.now(),
          };

          // 添加新元素到画布
          addElement(newElement);

          // 将新元素添加到选择集
          newSelectedIds[newId] = true;
        });

        // 更新选择状态为新添加的元素
        setSelectedElementIds(newSelectedIds);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      // 处理空格键松开
      if (e.key === ' ') {
        setIsSpacePressed(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [
    onDraftKey,
    selectedElementIds,
    deleteElement,
    setSelectedElementIds,
    editingText,
    isSpacePressed,
    setIsSpacePressed,
    currentTool,
    setCurrentTool,
    undo,
    redo,
    getElements,
    addElement,
    getCanvasCoordinates,
    copiedElements, // 添加复制的元素到依赖数组
    onAiUndo,
    onAiRedo,
    onAiEscape,
    onZoomIn,
    onZoomOut,
    onZoomReset,
    onShowShortcuts,
  ]);
};
