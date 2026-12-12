import { useEffect } from 'react';
import { createImage } from '../ElementUtils';
import type { ExcalidrawElement, PointerCoords } from '../types';

interface UseImageHandlingOptions {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  zoomValue: number;
  /** 右键菜单位置（粘贴图片时优先使用） */
  contextMenuCoords: PointerCoords;
  contextMenuOpen: boolean;
  addElement: (element: ExcalidrawElement) => void;
  setSelectedElementIds: (ids: Record<string, boolean>) => void;
  /** 最近一次鼠标位置，用于把图片放到光标处 */
  cursorPositionRef: React.RefObject<PointerCoords | null>;
}

/**
 * 图片上传 / 粘贴处理：文件选择器、剪贴板图片、拖拽事件。
 * 从 Canvas 中拆出，主组件只负责画布本身。
 */
export const useImageHandling = ({
  width,
  height,
  scrollX,
  scrollY,
  zoomValue,
  contextMenuCoords,
  contextMenuOpen,
  addElement,
  setSelectedElementIds,
  cursorPositionRef,
}: UseImageHandlingOptions) => {
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅依赖影响图片落点的字段；contextMenuOpen 由 contextMenuCoords 覆盖
  useEffect(() => {
    // 监听图片上传事件
    const handleImageUpload = (event: CustomEvent) => {
      if (event.detail?.dataURL) {
        loadImageAndAddToCanvas(
          event.detail.dataURL,
          event.detail.fileType,
          event.detail.fileName,
        );
      }
    };

    // 监听图片粘贴事件（来自useKeyboardShortcuts的粘贴处理）
    const handleImagePaste = (event: CustomEvent) => {
      if (event.detail?.dataURL) {
        loadImageAndAddToCanvas(
          event.detail.dataURL,
          event.detail.fileType,
          event.detail.fileName,
          event.detail.position,
        );
      }
    };

    // 处理粘贴事件
    const handlePaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const blob = items[i].getAsFile();
          if (blob) {
            const reader = new FileReader();
            reader.onload = (e) => {
              if (e.target?.result) {
                // 使用当前鼠标位置，保证不为null
                const position = cursorPositionRef.current
                  ? {
                      x: cursorPositionRef.current.x,
                      y: cursorPositionRef.current.y,
                    }
                  : undefined;

                loadImageAndAddToCanvas(
                  e.target.result as string,
                  blob.type,
                  `pasted-image-${new Date().toISOString().slice(0, 10)}`,
                  position,
                );
              }
            };
            reader.readAsDataURL(blob);
            break;
          }
        }
      }
    };

    // 加载图片并添加到画布
    const loadImageAndAddToCanvas = (
      dataURL: string,
      fileType: string,
      fileName: string,
      position?: { x: number; y: number },
    ) => {
      // 创建图像对象以获取尺寸
      const img = new Image();
      img.src = dataURL;

      img.onload = () => {
        // 计算图像合适的尺寸
        const maxWidth = width * 0.7; // 画布宽度的70%
        const maxHeight = height * 0.7; // 画布高度的70%

        let imgWidth = img.width;
        let imgHeight = img.height;

        // 如果图像太大，按比例缩小
        if (imgWidth > maxWidth || imgHeight > maxHeight) {
          const ratio = Math.min(maxWidth / imgWidth, maxHeight / imgHeight);
          imgWidth *= ratio;
          imgHeight *= ratio;
        }

        // 确定图像放置位置
        let x: number;
        let y: number;

        if (position) {
          // 如果提供了特定位置，使用该位置
          x = position.x;
          y = position.y;
        } else if (contextMenuOpen) {
          // 如果上下文菜单打开，使用其坐标
          x = contextMenuCoords.x;
          y = contextMenuCoords.y;
        } else {
          // 尝试使用最近的鼠标位置
          const mousePos = cursorPositionRef.current;
          if (mousePos) {
            x = mousePos.x;
            y = mousePos.y;
          } else {
            // 最后才回退到画布中心
            x = width / 2 - imgWidth / 2 - scrollX / zoomValue;
            y = height / 2 - imgHeight / 2 - scrollY / zoomValue;
          }
        }

        // 创建新的图像元素
        const imageElement = createImage(
          x,
          y,
          imgWidth,
          imgHeight,
          dataURL,
          fileType,
          fileName,
        );

        // 添加元素到画布
        addElement(imageElement);

        // 选中新添加的元素
        setSelectedElementIds({ [imageElement.id]: true });
      };

      // 处理加载失败的情况
      img.onerror = () => {
        console.error('Failed to load image');
        // 可以添加错误提示
      };
    };

    // 注册事件监听器
    document.addEventListener(
      'image-upload',
      handleImageUpload as EventListener,
    );
    document.addEventListener('image-paste', handleImagePaste as EventListener);
    document.addEventListener('paste', handlePaste);

    // 清理函数
    return () => {
      document.removeEventListener(
        'image-upload',
        handleImageUpload as EventListener,
      );
      document.removeEventListener(
        'image-paste',
        handleImagePaste as EventListener,
      );
      document.removeEventListener('paste', handlePaste);
    };
  }, [
    width,
    height,
    scrollX,
    scrollY,
    zoomValue,
    addElement,
    setSelectedElementIds,
    contextMenuCoords,
    cursorPositionRef,
  ]);
};
