import type React from 'react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type CollaborationSession,
  collaborationService,
} from '../services/CollaborationService';
import { useCanvasStore } from '../store/';
import { useBoardStore } from '../store/boards';
import { Modal } from '../ui/Modal';
import { resolveCanvasBackground, useThemeStore } from '../ui/theme';
import {
  CollaborationCursors,
  CollaborationDialog,
  CollaborationStatusBar,
  ScaleRuler,
  SelectionOverlay,
  StylePanel,
  TextEditor,
} from './components';
import {
  PenOverlay,
  PlaybackPanel,
  useFramePlayback,
} from './components/ai/frame';
import { ModelSettings } from './components/ai/ModelSettings';
import { VoiceSettings } from './components/ai/VoiceSettings';
import { BoardSwitcher } from './components/BoardSwitcher';
import { ContextMenu } from './components/ContextMenu';
import { type SaveState, SaveStatus } from './components/SaveStatus';
import { ShortcutHelp } from './components/ShortcutHelp';
import {
  resetZoom,
  ZoomControl,
  zoomByShortcut,
} from './components/ZoomControl';
import { bindingDistance, boundArrowGeometry, computeArrowRoute, edgePoint, isBindable, nearestPort, portSides, type RouteSide } from './core/arrowRouting';
import { boundsOverlap, elementBounds, elementContainsPoint } from './core/geometry';
import { createText } from './ElementUtils';
import {
  useCanvasGestures,
  useElementCreation,
  useElementInteraction,
  useKeyboardShortcuts,
  useTextEditor,
} from './hooks';
import { useCollaborationSync } from './hooks/useCollaborationSync';
import { useImageHandling } from './hooks/useImageHandling';
import { usePolyline } from './hooks/usePolyline';
import { useTouchGestures } from './hooks/useTouchGestures';
import { Renderer } from './Renderer';
import { Toolbar } from './Toolbar';
import type {
  ExcalidrawElement,
  ExcalidrawTextElement,
  NonDeletedExcalidrawElement,
  PointerCoords,
} from './types';
import type { CreatingElement } from './types/interactionTypes';
import { getScenePointerCoords } from './utils/coordinateUtils';

/** 新建文本元素时的默认尺寸，避免出现 0 宽高导致无法点击 */
const DEFAULT_TEXT_WIDTH = 160;
const DEFAULT_TEXT_HEIGHT = 28;

const BIND_TOLERANCE = 12;

function planBinding(start: ExcalidrawElement | null, end: ExcalidrawElement | null,
  from: RouteSide | undefined, to: RouteSide | undefined, obstacles: readonly ExcalidrawElement[]) {
  if (!start || !end || start.id === end.id) return null;
  const route = computeArrowRoute({ element: start }, { element: end }, {
    obstacles,
    fixedStart: from && { side: from, focus: 0 },
    fixedEnd: to && { side: to, focus: 0 },
  });
  if (!route) return null;
  return {
    ...boundArrowGeometry(route),
    startBinding: { elementId: start.id, side: route.start.side, focus: 0, pinned: !!from },
    endBinding: { elementId: end.id, side: route.end.side, focus: 0, pinned: !!to },
  };
}

/** 拖拽距离小于该值视为单击（屏幕像素） */
const CLICK_SLOP = 3;

/** 操作来源标记：区分本地操作与远程协同消息 */
type UpdateSource = 'local' | 'remote';

const UPDATE_SOURCE: Record<'LOCAL' | 'REMOTE', UpdateSource> = {
  LOCAL: 'local',
  REMOTE: 'remote',
};

interface CanvasProps {
  width: number;
  height: number;
  showCollaborationDialog?: boolean;
  collaborationSession?: CollaborationSession | null;
  setShowCollaborationDialog: (show: boolean) => void;
  onCollaborationSessionChange: (
    session: CollaborationSession | null | undefined,
  ) => void;
}

const ChatSidebar = lazy(() => import('./components/ai/chat/ChatSidebar'));
const AIDialog = lazy(() =>
  import('./components/AIDialog').then((module) => ({
    default: module.AIDialog,
  })),
);

export const Canvas: React.FC<CanvasProps> = ({
  width: fullWidth,
  height,
  showCollaborationDialog,
  collaborationSession,
  setShowCollaborationDialog,
  onCollaborationSessionChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 画布可视区域（包含画布与浮动控件），滚轮缩放绑定在这里
  const canvasSurfaceRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [isSpacePressed, setIsSpacePressed] = useState(false);

  // 添加上下文菜单状态
  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    position: { x: number; y: number };
    canvasCoords: { x: number; y: number };
  }>({
    isOpen: false,
    position: { x: 0, y: 0 },
    canvasCoords: { x: 0, y: 0 },
  });

  // 添加协同编辑相关状态
  const lastCursorPositionRef = useRef<PointerCoords | null>(null);
  const throttleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Zustand store hooks
  const currentTool = useCanvasStore((state) => state.currentTool);
  const setCurrentTool = useCanvasStore((state) => state.setCurrentTool);
  const selectedElementIds = useCanvasStore(
    (state) => state.selectedElementIds,
  );
  const setSelectedElementIds = useCanvasStore(
    (state) => state.setSelectedElementIds,
  );
  const viewBackgroundColor = useCanvasStore(
    (state) => state.viewBackgroundColor,
  );
  const zoom = useCanvasStore((state) => state.zoom);
  const scrollX = useCanvasStore((state) => state.scrollX);
  const scrollY = useCanvasStore((state) => state.scrollY);
  const setScrollPosition = useCanvasStore((state) => state.setScrollPosition);
  const setZoom = useCanvasStore((state) => state.setZoom);
  const addElement = useCanvasStore((state) => state.addElement);
  const updateElement = useCanvasStore((state) => state.updateElement);
  const deleteElement = useCanvasStore((state) => state.deleteElement);
  const getNonDeletedElements = useCanvasStore(
    (state) => state.getNonDeletedElements,
  );
  const getElements = useCanvasStore((state) => state.getElements);
  const appstate = useCanvasStore((state) => state);
  const elements = useCanvasStore((state) => state.elements);

  // 获取撤销和重做函数
  const undo = useCanvasStore((state) => state.undo);
  const redo = useCanvasStore((state) => state.redo);
  const startRecordingHistory = useCanvasStore(
    (state) => state.startRecordingHistory,
  );
  const stopRecordingHistory = useCanvasStore(
    (state) => state.stopRecordingHistory,
  );

  // 撤销/重做：AI 逐帧绘制期间，一次撤销会整体撤回本次 AI 绘制（见键盘快捷键里的
  // onAiUndo/onAiRedo 拦截），避免逐帧创建的元素产生几十条撤销记录。
  const framePlaybackRef = useRef<typeof framePlayback | null>(null);

  // 在相关状态导入处添加 showGrid
  const showGrid = useCanvasStore((state) => state.showGrid);

  // 添加比例尺相关状态
  const showRulers = useCanvasStore((state) => state.showRulers);
  const rulerUnit = useCanvasStore((state) => state.rulerUnit);

  // 添加 AIDialog 相关状态
  const [showAIDialog, setShowAIDialog] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatLoaded, setChatLoaded] = useState(false);
  const [panelWidth, setPanelWidth] = useState(388);
  const [classic, setClassic] = useState(false);
  const chatWidth = Math.min(
    fullWidth,
    Math.max(332, Math.min(panelWidth, fullWidth * 0.48)),
  );
  const width =
    chatOpen && fullWidth >= 900 ? fullWidth - chatWidth : fullWidth;
  useEffect(() => {
    useCanvasStore.setState({ width, height });
  }, [width, height]);
  // 快捷键说明面板
  const [showShortcuts, setShowShortcuts] = useState(false);
  // 全局模型设置
  const [showModelSettings, setShowModelSettings] = useState(false);
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const hasModalOpen =
    showAIDialog ||
    showModelSettings ||
    showVoiceSettings ||
    showShortcuts ||
    showCollaborationDialog;

  // 画板菜单展开时，左侧样式面板临时让位，避免两个浮层叠在一起
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const [bindingHighlightId, setBindingHighlightId] = useState<string | null>(
    null,
  );

  // ---- 多画板 ----
  const saveActiveBoard = useBoardStore((state) => state.saveActiveBoard);
  const loadBoard = useBoardStore((state) => state.loadBoard);
  const activeBoardId = useBoardStore((state) => state.activeBoardId);

  // 自动保存状态
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 把当前画布写回当前画板（切换前 / 定时调用） */
  const persistCurrentBoard = useCallback(() => {
    const store = useCanvasStore.getState();
    try {
      saveActiveBoard(store.elements, store.viewBackgroundColor);
      setSavedAt(Date.now());
      setSaveState('saved');
      setSaveError(null);
    } catch (error) {
      setSaveState('error');
      setSaveError(error instanceof Error ? error.message : '保存失败');
    }
  }, [saveActiveBoard]);

  // 内容变化后防抖保存：600ms 静默即写入
  // biome-ignore lint/correctness/useExhaustiveDependencies: 通过 elements 变化触发防抖保存
  useEffect(() => {
    if (!activeBoardId) return;
    setSaveState('saving');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      persistCurrentBoard();
    }, 600);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [elements, activeBoardId, persistCurrentBoard]);

  // 离开页面前确保写入（localStorage 是同步的，这里只是最后兜底）
  useEffect(() => {
    const flush = () => persistCurrentBoard();
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, [persistCurrentBoard]);

  /** 切换到另一个画板：先存旧内容，再载入新内容 */
  const switchToBoard = (id: string) => {
    if (framePlayback.hasSession) framePlayback.close();
    // 先切换到目标画板（更新 activeBoardId），再载入它的内容
    useBoardStore.getState().switchBoard(id);
    const elements = loadBoard(id);
    const board = useBoardStore.getState().boards.find((b) => b.id === id);
    useCanvasStore.getState().replaceAllElements(elements);
    useCanvasStore.setState({
      viewBackgroundColor: board?.viewBackgroundColor ?? '',
      selectedElementIds: {},
      undoStack: [],
      redoStack: [],
      isCurrentlyRecording: false,
    });
    requestAnimationFrame(forceRender);
  };

  // 首次挂载时从当前画板载入内容（后续切换由 switchToBoard 负责）
  const initialLoadRef = useRef(false);
  useEffect(() => {
    if (!activeBoardId || initialLoadRef.current) return;
    initialLoadRef.current = true;
    const elements = loadBoard(activeBoardId);
    useCanvasStore.getState().replaceAllElements(elements);
  }, [activeBoardId, loadBoard]);

  // AI 逐帧绘制：播放器 + 画布状态
  const framePlayback = useFramePlayback({
    collaboration: {
      isConnected: () => collaborationSession?.isConnected === true,
      addElement: (element) => collaborationService.addElement(element),
      updateElement: (id, updates) =>
        collaborationService.updateElement(id, updates),
      deleteElement: (id) => collaborationService.deleteElement(id),
    },
  });

  // 手动触发渲染函数
  const renderNow = () => {
    if (rendererRef.current) {
      try {
        const elements = getNonDeletedElements();
        const appState = {
          viewBackgroundColor,
          zoom,
          offsetLeft: 0,
          offsetTop: 0,
          width,
          height,
          selectedElementIds,
          scrollX,
          scrollY,
          currentTool,
          gridSize: 20,
          showGrid, // 添加网格显示状态
          showRulers,
          rulerUnit,
          bindingHighlightId,
          arrowPreview: preview && editingArrowId ? { id: editingArrowId, ...preview } : null,
        };
        rendererRef.current.render(elements, appState);
      } catch (error) {
        console.error('强制渲染时出错:', error);
      }
    }
  };

  // 对外暴露稳定的 forceRender：内部始终调用最新的 renderNow，
  // 避免把每帧都会变化的函数作为 effect 依赖。
  const renderNowRef = useRef(renderNow);
  renderNowRef.current = renderNow;
  const forceRender = useCallback(() => renderNowRef.current(), []);

  // 创建带协同功能的操作函数，增加操作来源标记
  const handleAddElementWithCollaboration = useCallback(
    (element: ExcalidrawElement, source = UPDATE_SOURCE.LOCAL) => {
      // 确保元素有版本和时间戳
      if (!element.version) {
        element.version = 1;
      }
      if (!element.lastModified) {
        element.lastModified = Date.now();
      }

      // 只有本地操作才需要记录历史和发送到服务器
      if (source === UPDATE_SOURCE.LOCAL) {
        // 添加元素是离散操作，直接记录历史
        addElement(element);
        if (collaborationSession?.isConnected) {
          collaborationService.addElement(element);
        }
      } else {
        // 远程操作直接应用，不记录历史
        const { scene } = useCanvasStore.getState();
        const elementWithVersion = {
          ...element,
          version: element.version || 1,
          lastModified: element.lastModified || Date.now(),
        };
        scene.addElement(elementWithVersion);
        useCanvasStore.setState({
          scene: scene,
          elements: [...scene.getElements()],
        });
      }
    },
    [addElement, collaborationSession],
  );

  const handleUpdateElementWithCollaboration = useCallback(
    (
      elementId: string,
      updates: Partial<ExcalidrawElement>,
      source = UPDATE_SOURCE.LOCAL,
    ) => {
      // 获取当前元素
      const currentElement = useCanvasStore
        .getState()
        .scene.getElementById(elementId);
      // 如果元素存在，记录原始版本号用于冲突检测
      if (currentElement && source === UPDATE_SOURCE.LOCAL) {
        if (currentElement.locked && updates.locked !== false) return;
        updates = {
          ...updates,
          originalVersion: currentElement.version || 1,
          version: (currentElement.version || 1) + 1,
          lastModified: Date.now(),
        };
      }

      // 只有本地操作才需要记录历史和发送到服务器
      if (source === UPDATE_SOURCE.LOCAL) {
        updateElement(elementId, updates);
        if (collaborationSession?.isConnected) {
          collaborationService.updateElement(elementId, updates);
        }
      } else {
        // 远程操作直接应用，不记录历史
        const { scene } = useCanvasStore.getState();
        const element = scene.getElementById(elementId);
        if (element) {
          scene.updateElement(elementId, { ...element, ...updates });
        } else {
          scene.updateElement(elementId, updates);
        }
        useCanvasStore.setState({
          scene: scene,
          elements: [...scene.getElements()],
        });
      }
    },
    [updateElement, collaborationSession],
  );

  /**
   * 批量更新多个元素（拖拽多选时每次移动都会调用）。
   * 本地只产生一个历史点，并把变化同步给协作者。
   */
  /** 命中测试：交给 Scene 的空间索引（O(1) 而非遍历全部元素），已删除元素不参与命中 */
  const getElementAt = useCallback((x: number, y: number) => {
    const hit = useCanvasStore.getState().scene.getElementAtPosition(x, y);
    return hit && !hit.isDeleted
      ? (hit as NonDeletedExcalidrawElement)
      : undefined;
  }, []);

  const handleUpdateElementsWithCollaboration = useCallback(
    (
      updates: Array<{ id: string; changes: Partial<ExcalidrawElement> }>,
      source: 'local' | 'remote' = UPDATE_SOURCE.LOCAL,
    ) => {
      if (updates.length === 0) return;
      const store = useCanvasStore.getState();

      if (source === UPDATE_SOURCE.LOCAL) {
        updates = updates.filter(({id}) => !store.scene.getElementById(id)?.locked);
        store.updateElements(updates);
        if (collaborationSession?.isConnected) {
          for (const { id, changes } of updates) {
            collaborationService.updateElement(id, changes);
          }
        }
      } else {
        store.updateElements(updates);
      }
    },
    [collaborationSession],
  );

  const handleDeleteElementWithCollaboration = useCallback(
    (elementId: string, source = UPDATE_SOURCE.LOCAL) => {
      // 只有本地操作才需要记录历史和发送到服务器
      if (source === UPDATE_SOURCE.LOCAL) {
        if (useCanvasStore.getState().scene.getElementById(elementId)?.locked) return;
        deleteElement(elementId);
        if (collaborationSession?.isConnected) {
          collaborationService.deleteElement(elementId);
        }
      } else {
        // 远程操作直接应用，不记录历史
        const { scene } = useCanvasStore.getState();
        scene.deleteElement(elementId);
        useCanvasStore.setState({
          scene: scene,
          elements: [...scene.getElements()],
        });
      }
    },
    [deleteElement, collaborationSession],
  );

  const updateTextWithCollaboration = (
    elementId: string,
    updates: Partial<ExcalidrawElement>,
  ) => {
    if (collaborationSession?.isConnected) {
      collaborationService.updateElement(elementId, updates);
    }
    updateElement(elementId, updates);
  };

  const {
    editingText,
    setEditingText,
    handleTextInputChange,
    handleTextInputBlur,
    handleTextInputKeyDown,
  } = useTextEditor(updateTextWithCollaboration, forceRender);

  const {
    dragInfo,
    setDragInfo,
    resizeInfo,
    setResizeInfo,
    selectionBox,
    setSelectionBox,
    handleEraserMouseDown: originalHandleEraserMouseDown,
    handleElementDrag,
    handleElementResize,
    updateSelectionBox,
  } = useElementInteraction(
    handleUpdateElementsWithCollaboration,
    handleUpdateElementWithCollaboration,
    handleDeleteElementWithCollaboration,
    getNonDeletedElements,
    getElementAt,
    forceRender,
  );

  // 覆盖橡皮擦处理函数，支持协同
  const handleEraserMouseDown = (sceneCoords: PointerCoords) => {
    originalHandleEraserMouseDown(sceneCoords);
  };

  const {
    creatingElement,
    setCreatingElement,
    handleElementCreationStart,
    handleElementCreationResize,
    freeDrawing,
    startFreeDrawing,
    updateFreeDrawing,
    finishFreeDrawing,
  } = useElementCreation(
    handleAddElementWithCollaboration,
    handleUpdateElementWithCollaboration,
    setSelectedElementIds,
    forceRender,
  );

  const { panInfo, setPanInfo, handlePan } = useCanvasGestures({
    setZoom,
    setScrollPosition,
  });

  // 缩放快捷键以画布视为中心，尺寸取当前窗口
  const getViewportSize = () => {
    const el = canvasSurfaceRef.current;
    return {
      width: el?.clientWidth || window.innerWidth,
      height: el?.clientHeight || window.innerHeight,
    };
  };

  const polyline = usePolyline(currentTool === 'polyline', activeBoardId, zoom.value,
    scrollX, scrollY, handleAddElementWithCollaboration, setSelectedElementIds);

  // 使用键盘快捷键
  useKeyboardShortcuts({
    onDraftKey: polyline.onKey,
    selectedElementIds,
    deleteElement: handleDeleteElementWithCollaboration,
    setSelectedElementIds,
    editingText: !!editingText,
    isSpacePressed,
    setIsSpacePressed,
    currentTool,
    setCurrentTool,
    undo,
    redo,
    getElements,
    addElement,
    getCanvasCoordinates: (clientX, clientY) =>
      getScenePointerCoords(
        clientX,
        clientY,
        canvasRef,
        scrollX,
        scrollY,
        zoom.value,
      ),
    onZoomIn: () => zoomByShortcut(1, getViewportSize),
    onZoomOut: () => zoomByShortcut(-1, getViewportSize),
    onZoomReset: () => resetZoom(getViewportSize),
    onShowShortcuts: () => setShowShortcuts((v) => !v),
    onAiUndo: () => {
      const frame = framePlaybackRef.current;
      if (!frame?.batchOpen()) return false;
      frame.rollback();
      return true;
    },
    onAiRedo: () => framePlaybackRef.current?.batchOpen() ?? false,
    onAiEscape: () => {
      const frame = framePlaybackRef.current;
      if (!frame?.hasSession) return false;
      if (frame.state.status === 'playing' || frame.state.status === 'paused') {
        frame.cancel();
        return false;
      }
      if (
        frame.state.status === 'completed' ||
        frame.state.status === 'cancelled'
      ) {
        frame.commit();
        return true;
      }
      return false;
    },
  });

  // 让撤销包装器与播放器保持同步（ref 可变，不触发重渲染）
  framePlaybackRef.current = framePlayback;

  // AI 逐帧绘制面板快捷键：空格 播放/暂停、→ 下一步
  // 依赖 ref 而不是 framePlayback：控制器每次渲染都是新对象，
  // 直接依赖会导致监听被反复卸载重装。
  const spacePressedRef = useRef(isSpacePressed);
  spacePressedRef.current = isSpacePressed;

  useEffect(() => {
    const handleFrameKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // 焦点在进度条上时，方向键应该留给进度条自己微调帧
      if (target?.classList?.contains('aif-scrubber')) return;
      // 表单控件里的空格 / 方向键属于该控件本身，不能被播放快捷键抢走
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const playback = framePlaybackRef.current;
      if (!playback?.hasSession) return;
      const status = playback.state.status;

      if (e.key === ' ' && !spacePressedRef.current) {
        // 播放中：空格暂停；暂停时：空格继续
        if (status === 'playing') {
          e.preventDefault();
          playback.pause();
        }
        // 注意：暂停状态下不抢占空格，避免与画布的“按住空格平移”冲突，
        // 继续播放请点击播放按钮或按 →。
        return;
      }

      if (
        e.key === 'ArrowRight' &&
        (status === 'playing' || status === 'paused' || status === 'idle')
      ) {
        e.preventDefault();
        playback.next();
      }
    };

    window.addEventListener('keydown', handleFrameKeyDown);
    return () => window.removeEventListener('keydown', handleFrameKeyDown);
  }, []);

  // 添加样式面板状态
  const [showStylePanel, setShowStylePanel] = useState(false);

  // 获取当前选中的元素
  const selectedElements = getNonDeletedElements().filter(
    (element) => selectedElementIds[element.id],
  );

  // 关闭样式面板
  const handleCloseStylePanel = () => {
    setShowStylePanel(false);
  };

  // 修改处理元素选择的逻辑，当元素被选中时显示样式面板
  useEffect(() => {
    if (Object.keys(selectedElementIds).length > 0) {
      setShowStylePanel(true);
    } else {
      setShowStylePanel(false);
    }
  }, [selectedElementIds]);

  // ---- 协同编辑同步（抽为独立 hook） ----
  useCollaborationSync({
    collaborationSession,
    onCollaborationSessionChange,
    forceRender,
    getElements,
    handleAddElementWithCollaboration,
    handleUpdateElementWithCollaboration,
    handleDeleteElementWithCollaboration,
    lastCursorPositionRef,
  });

  // 初始化渲染器
  useEffect(() => {
    if (canvasRef.current && !initialized) {
      rendererRef.current = new Renderer(canvasRef.current);
      setInitialized(true);
    }
  }, [initialized]);

  // 主题切换时重绘画布（未单独设置画布颜色时背景跟随主题）
  const themeMode = useThemeStore((state) => state.resolved);

  // 当场景或状态变化时重新渲染
  // biome-ignore lint/correctness/useExhaustiveDependencies: 通过依赖 elements / themeMode 触发重绘，函数体内读取最新渲染状态
  useEffect(() => {
    if (!editingText) forceRender();
  }, [
    forceRender,
    viewBackgroundColor,
    zoom,
    width,
    height,
    selectedElementIds,
    scrollX,
    scrollY,
    currentTool,
    editingText,
    showGrid,
    showRulers,
    rulerUnit,
    elements,
    themeMode,
    bindingHighlightId,
  ]);

  // 处理窗口大小变化
  useEffect(() => {
    const handleResize = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      // 按设备像素比放大 backing store，配合 Renderer 内的 dpr 缩放保持清晰
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      rendererRef.current?.setPixelRatio(dpr);
      requestAnimationFrame(forceRender);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [width, height, forceRender]);

  // 打开模型设置时收起 AI 对话框，避免两层弹窗叠在一起
  const openModelSettings = () => {
    setShowAIDialog(false);
    setShowModelSettings(true);
  };

  const handleCloseCollaborationDialog = () => {
    setShowCollaborationDialog(false);
  };

  const handleJoinRoom = (session: CollaborationSession) => {
    onCollaborationSessionChange(session);
    setShowCollaborationDialog(false);

    const elements = getNonDeletedElements();
    if (elements.length) collaborationService.syncScene([...elements], {});
  };

  const handleLeaveRoom = () => {
    collaborationService.leaveRoom();
    onCollaborationSessionChange(null);
  };

  // 修改 handleMouseMove 函数，确保光标位置实时更新
  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (editingText || hasModalOpen) return;

    const { clientX, clientY, shiftKey } = e;
    const sceneCoords = getScenePointerCoords(
      clientX,
      clientY,
      canvasRef,
      scrollX,
      scrollY,
      zoom.value,
    );

    // 保存光标位置，用于协同编辑
    lastCursorPositionRef.current = sceneCoords;
    if (currentTool === 'polyline' && !panInfo) polyline.move(sceneCoords);

    // 如果有其他人在房间，且距离上次发送已超过100ms，立即发送位置更新
    if (
      collaborationSession &&
      collaborationSession.connectedUsers.length > 1 &&
      !throttleTimeoutRef.current
    ) {
      throttleTimeoutRef.current = setTimeout(() => {
        throttleTimeoutRef.current = null;
        if (lastCursorPositionRef.current) {
          collaborationService.updateCursorPosition(
            lastCursorPositionRef.current.x,
            lastCursorPositionRef.current.y,
          );
        }
      }, 100);
    }

    // 拖拽创建形状：实时按拖拽范围更新尺寸
    if (creatingElement) {
      handleElementCreationResize(sceneCoords, creatingElement, shiftKey);
      if (creatingElement.type === 'arrow') {
        const target = findBindableTarget(
          sceneCoords,
          creatingElement.elementId,
        );
        setBindingHighlightId(target?.id ?? null);
      } else if (bindingHighlightId) {
        setBindingHighlightId(null);
      }
      return;
    }

    // 处理自由绘制更新 - 提高优先级
    if (freeDrawing && currentTool === 'freeDraw') {
      updateFreeDrawing(sceneCoords);
      return;
    }

    if (panInfo) {
      handlePan(clientX, clientY, scrollX, scrollY);
      return;
    }

    if (dragInfo) {
      handleElementDrag(sceneCoords, dragInfo);
      return;
    }

    if (resizeInfo) {
      handleElementResize(sceneCoords, resizeInfo);
      if (resizeInfo.element.type === 'arrow') {
        const target = findBindableTarget(sceneCoords, resizeInfo.element.id);
        setBindingHighlightId(target?.id ?? null);
      } else if (bindingHighlightId) {
        setBindingHighlightId(null);
      }
      return;
    }

    if (selectionBox) {
      updateSelectionBox(sceneCoords, selectionBox);
    }
    if (currentTool === 'arrow') {
      setBindingHighlightId(findBindableTarget(sceneCoords, '')?.id ?? null);
    }
  };

  // 触屏手势：双指捏合缩放、单指平移、轻点选择
  useTouchGestures(canvasSurfaceRef, {
    enabled: !hasModalOpen,
    onPan: (dx, dy) => {
      const store = useCanvasStore.getState();
      store.setScrollPosition(store.scrollX + dx, store.scrollY + dy);
    },
    onZoom: (scale, centerX, centerY) => {
      const store = useCanvasStore.getState();
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const current = store.zoom.value;
      const next = Math.min(10, Math.max(0.1, current * scale));
      if (Math.abs(next - current) < 1e-6) return;

      const x = centerX - rect.left;
      const y = centerY - rect.top;
      const sceneX = (x - store.scrollX) / current;
      const sceneY = (y - store.scrollY) / current;
      store.setScrollPosition(x - sceneX * next, y - sceneY * next);
      store.setZoom(next);
    },
    onTap: (clientX, clientY) => {
      const store = useCanvasStore.getState();
      if (store.currentTool !== 'selection') return;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const x = (clientX - rect.left - store.scrollX) / store.zoom.value;
      const y = (clientY - rect.top - store.scrollY) / store.zoom.value;
      // 从后往前找最上层元素
      const live = store.getNonDeletedElements();
      for (let i = live.length - 1; i >= 0; i--) {
        const el = live[i];
        if (
          x >= el.x &&
          x <= el.x + el.width &&
          y >= el.y &&
          y <= el.y + el.height
        ) {
          store.setSelectedElementIds({ [el.id]: true });
          return;
        }
      }
      store.setSelectedElementIds({});
    },
  });

  // 组件卸载时断开连接
  useEffect(() => {
    return () => {
      if (collaborationService.isInRoom()) {
        collaborationService.leaveRoom();
      }
    };
  }, []);

  // 处理鼠标滚轮缩放（缩放以指针为锚点，平移按屏幕像素计算）
  const handleWheel = (e: WheelEvent) => {
    if (editingText) return;

    const isZooming = e.ctrlKey || e.metaKey;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;

    // 触控板双指缩放时浏览器会自带页面缩放，统一在这里接管
    e.preventDefault();

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const currentZoom = zoom.value;

    if (!isZooming) {
      // 普通滚轮 = 平移。按屏幕像素平移，并按当前缩放换算，滚动速度才不受缩放影响
      setScrollPosition(scrollX - e.deltaX, scrollY - e.deltaY);
      return;
    }

    // deltaMode: 0=像素 1=行 2=页，不同设备/浏览器单位不同，先归一化
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
    const delta = e.deltaY * unit;

    // 指数缩放：小滚动平滑、大滚动也不会一步跳到极限
    const factor = Math.exp(-delta * 0.0015);
    const newZoom = Math.min(10, Math.max(0.1, currentZoom * factor));
    if (Math.abs(newZoom - currentZoom) < 1e-6) return;

    // 保持指针下方的场景内容不动
    const sceneX = (x - scrollX) / currentZoom;
    const sceneY = (y - scrollY) / currentZoom;
    const newScrollX = x - sceneX * newZoom;
    const newScrollY = y - sceneY * newZoom;

    setScrollPosition(newScrollX, newScrollY);
    setZoom(newZoom);
  };

  // React 的 onWheel 是 passive 的，无法阻止浏览器默认缩放，因此手动注册非 passive 监听
  const handleWheelRef = useRef(handleWheel);
  handleWheelRef.current = handleWheel;

  useEffect(() => {
    const surfaceRef = canvasSurfaceRef.current;
    if (!surfaceRef) return;

    const onWheel = (event: WheelEvent) => {
      // 模态框打开或指针在浮层面板（AI 面板、样式面板、弹窗、菜单等）内时，绝不驱动背后画布
      if (document.querySelector('[data-lk-modal-open="true"]')) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.closest?.(
          '[data-lk-floating], [data-lk-overlay-open="true"], [role="dialog"], .lk-overlay',
        )
      ) {
        return;
      }
      handleWheelRef.current(event);
    };

    surfaceRef.addEventListener('wheel', onWheel, { passive: false });
    return () => surfaceRef.removeEventListener('wheel', onWheel);
  }, []);

  // 打开任意弹窗时立刻中止画布拖拽/平移/拉伸状态，避免残留手势让背后画布继续跟随鼠标
  useEffect(() => {
    if (!hasModalOpen) return;
    setPanInfo(null);
    setDragInfo(null);
    setResizeInfo(null);
    setSelectionBox(null);
    setCreatingElement(null);
    setBindingHighlightId(null);
  }, [
    hasModalOpen,
    setCreatingElement,
    setDragInfo,
    setPanInfo,
    setResizeInfo,
    setSelectionBox,
  ]);

  // 处理鼠标按下事件
  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    // 如果正在编辑文本，则不处理鼠标事件
    if (editingText || hasModalOpen) {
      return;
    }

    const { clientX, clientY } = e;
    const sceneCoords = getScenePointerCoords(
      clientX,
      clientY,
      canvasRef,
      scrollX,
      scrollY,
      zoom.value,
    );

    // 如果是空格键按下、中键按下或者当前工具是手形工具，则开始平移
    if (
      isSpacePressed ||
      e.buttons === 4 ||
      e.button === 1 ||
      currentTool === 'hand'
    ) {
      setPanInfo({
        startX: clientX,
        startY: clientY,
        startScrollX: scrollX,
        startScrollY: scrollY,
      });
      return;
    }

    if (e.button !== 0) return;
    if (currentTool === 'polyline') {
      if (e.detail < 2) polyline.addPoint(sceneCoords);
      return;
    }

    // 获取所有元素和当前选中的元素
    const elements = getNonDeletedElements();
    const selectedElementIds = appstate.selectedElementIds;
    const selectedElementsArray = elements.filter(
      (element) => selectedElementIds[element.id],
    );

    // 检查是否点击了拉伸点（只适用于单元素选择）
    if (
      (currentTool === 'selection' || !currentTool) &&
      rendererRef.current &&
      selectedElementsArray.length === 1
    ) {
      const selectedElement = selectedElementsArray[0];
      const resizeHandle = rendererRef.current.getResizeHandleAtPosition(
        selectedElement,
        sceneCoords.x,
        sceneCoords.y,
        zoom.value,
      );

      if (resizeHandle) {
        // 开始拉伸操作
        setResizeInfo({
          element: selectedElement,
          handle: resizeHandle,
          originalElement: { ...selectedElement },
          originalMouseX: sceneCoords.x,
          originalMouseY: sceneCoords.y,
        });
        // 开始记录历史
        startRecordingHistory();
        return;
      }
    }

    // 判断是否有元素被选中
    const hasSelectedElements = selectedElementsArray.length > 0;

    // 检查点击是否在任何选中的元素内部
    const isClickInsideSelectedElement = selectedElementsArray.some(
      (element) => elementContainsPoint(element, sceneCoords.x, sceneCoords.y),
    );

    // 如果有选中的元素且当前工具是选择工具
    if (hasSelectedElements && (currentTool === 'selection' || !currentTool)) {
      // 如果点击在选中元素内部，开始拖动操作
      if (isClickInsideSelectedElement) {
        if (selectedElementsArray.some(element => element.locked)) return;
        setDragInfo({
          elementIds: selectedElementsArray.map((el) => el.id),
          startX: sceneCoords.x,
          startY: sceneCoords.y,
          originalElements: selectedElementsArray.map((el) => ({ ...el })),
        });
        // 开始记录历史
        startRecordingHistory();
        return;
      }

      // 点击在选区外部，清除选择并开始新的选择
      // 但仅当点击非元素区域或按下Shift键时
      if (!e.shiftKey) {
        // 检查点击是否命中了任何元素
        let hitAnyElement = false;
        for (let i = elements.length - 1; i >= 0; i--) {
          const element = elements[i];
          if (elementContainsPoint(element, sceneCoords.x, sceneCoords.y)) {
            hitAnyElement = true;
            setSelectedElementIds({ [element.id]: true });
            if (element.locked) return;

            // 立即开始拖动此元素
            setDragInfo({
              elementIds: [element.id],
              startX: sceneCoords.x,
              startY: sceneCoords.y,
              originalElements: [{ ...element }],
            });
            // 开始记录历史
            startRecordingHistory();
            break;
          }
        }

        if (!hitAnyElement) {
          // 没有命中任何元素，清除选择并开始框选
          setSelectedElementIds({});
          setSelectionBox({
            startX: sceneCoords.x,
            startY: sceneCoords.y,
            x: sceneCoords.x,
            y: sceneCoords.y,
            width: 0,
            height: 0,
          });
        }
        return;
      }
    }

    // 如果点击在空白区域或当前不是选择工具
    switch (currentTool) {
      case 'selection':
        handleSelectionMouseDown(sceneCoords);
        break;
      case 'rectangle':
      case 'diamond':
      case 'ellipse':
      case 'line':
      case 'arrow':
        // 按下即开始拖拽创建，尺寸由拖拽范围决定
        handleElementCreationStart(currentTool, sceneCoords);
        break;
      case 'text':
        createTextAt(sceneCoords);
        break;
      case 'eraser':
        handleEraserMouseDown(sceneCoords);
        break;
      case 'freeDraw':
        startFreeDrawing(sceneCoords);
        break;
      default:
        handleSelectionMouseDown(sceneCoords);
    }
  };

  const handleMouseUp = () => {
    // 结束拖拽创建：过小的元素视为误触，直接删除
    if (creatingElement) {
      finishElementCreation(creatingElement);
      setCreatingElement(null);
    }
    if (resizeInfo && resizeInfo.element.type === 'arrow') {
      const latest = useCanvasStore
        .getState()
        .scene.getElementById(resizeInfo.element.id);
      if (latest) tryBindArrowElement(latest);
    }
    if (bindingHighlightId) setBindingHighlightId(null);
    // 操作结束时，停止历史记录 - 现在stopRecordingHistory会自动记录最终状态
    stopRecordingHistory();
    // 结束拉伸操作
    setResizeInfo(null);
    // 结束平移操作
    setPanInfo(null);
    // 结束拖动操作
    setDragInfo(null);

    // 结束选择框操作
    if (selectionBox && selectionBox.width > 5 && selectionBox.height > 5) {
      const elements = getNonDeletedElements();
      const selectedIds: Record<string, boolean> = {};
      const { x, y, width, height } = selectionBox;

      elements.forEach((element) => {
        if (boundsOverlap(elementBounds(element), { x1: x, y1: y, x2: x + width, y2: y + height })) {
          selectedIds[element.id] = true;
        }
      });

      setSelectedElementIds(selectedIds);
    }
    setSelectionBox(null);

    // 结束自由绘制
    if (freeDrawing) {
      finishFreeDrawing();
    }
  };

  // 处理选择工具的鼠标按下事件
  const handleSelectionMouseDown = (sceneCoords: PointerCoords) => {
    const hitElement = getElementAt(sceneCoords.x, sceneCoords.y);

    if (hitElement) {
      // 选中元素
      setSelectedElementIds({ [hitElement.id]: true });
    } else {
      // 取消选中
      setSelectedElementIds({});
      setSelectionBox({
        startX: sceneCoords.x,
        startY: sceneCoords.y,
        x: sceneCoords.x,
        y: sceneCoords.y,
        width: 0,
        height: 0,
      });
    }
  };

  /**
   * 结束拖拽创建。
   * - 拖拽太短（视为单击）：给一个合理的默认尺寸，避免出现看不见的小点
   * - 拖拽正常：保留拖拽出来的尺寸
   */
  const finishElementCreation = (created: CreatingElement) => {
    const element = useCanvasStore
      .getState()
      .scene.getElementById(created.elementId);
    if (!element) return;

    const isLinear = element.type === 'line' || element.type === 'arrow';
    const dragged = isLinear
      ? Math.hypot(element.width, element.height) > CLICK_SLOP
      : Math.abs(element.width) > CLICK_SLOP &&
        Math.abs(element.height) > CLICK_SLOP;

    if (!dragged) {
      // 单击：线条类保持固定长度，其余给默认尺寸
      const defaults = isLinear
        ? {
            width: 120,
            height: 0,
            points: [
              [0, 0],
              [120, 0],
            ] as Array<[number, number]>,
          }
        : { width: 120, height: 80 };
      useCanvasStore.getState().updateElementQuiet(created.elementId, defaults);
    }

    // 箭头：两端若落在可绑定元素上，自动吸附为「绑定箭头」。
    // 用长度判断而不是 dragged：纯水平/竖直的箭头 height 或 width 接近 0，
    // 但仍然是有效箭头，应该允许吸附。
    const arrowLongEnough =
      Math.hypot(element.width, element.height) > CLICK_SLOP * 2;
    if (element.type === 'arrow' && arrowLongEnough) {
      tryBindArrowElement(element, created);
    }

    // 保持当前工具，方便连续绘制（与常见白板一致）；按 Esc 或 V 可回到选择工具
    setSelectedElementIds({ [created.elementId]: true });
  };

  /** 查找指针附近可吸附的最近元素（用于拖拽高亮与松手绑定） */
  const findBindableTarget = (
    point: { x: number; y: number },
    excludeId: string,
  ): ExcalidrawElement | null => {
    const others = useCanvasStore.getState().getNonDeletedElements();
    let best: ExcalidrawElement | null = null;
    let bestGap = BIND_TOLERANCE / zoom.value;
    for (const el of others) {
      if (el.id === excludeId || !isBindable(el)) continue;
      const gap = bindingDistance(el, point);
      if (gap <= bestGap) {
        bestGap = gap;
        best = el;
      }
    }
    return best;
  };

  /**
   * 手画箭头吸附：起点/终点落在元素的边界容差内时，绑定到该元素。
   *
   * 绑定后箭头会随元素移动自动重算路径（见 Scene 里的重算逻辑），
   * 并在两个元素之间走正交避障路线——和 AI 的 connect 是同一套机制。
   */
  const arrowTargets = (
    arrow: ExcalidrawElement,
    created?: CreatingElement,
  ) => {
    const pts = arrow.points;
    const from =
      pts && pts.length >= 2
        ? { x: arrow.x + pts[0][0], y: arrow.y + pts[0][1] }
        : created
          ? { x: created.startX, y: created.startY }
          : { x: arrow.x, y: arrow.y };
    const to =
      pts && pts.length >= 2
        ? {
            x: arrow.x + pts[pts.length - 1][0],
            y: arrow.y + pts[pts.length - 1][1],
          }
        : created && created.endX !== undefined && created.endY !== undefined
          ? { x: created.endX, y: created.endY }
          : { x: arrow.x + arrow.width, y: arrow.y + arrow.height };

    const startEl = findBindableTarget(from, arrow.id);
    const endEl = findBindableTarget(to, arrow.id);
    const radius = BIND_TOLERANCE / zoom.value;
    return { startEl, endEl,
      startSide: startEl ? nearestPort(startEl, from, radius) : undefined,
      endSide: endEl ? nearestPort(endEl, to, radius) : undefined,
    };
  };

  const tryBindArrowElement = (arrow: ExcalidrawElement, created?: CreatingElement) => {
    const { startEl, endEl, startSide, endSide } = arrowTargets(arrow, created);
    const binding = planBinding(startEl, endEl, startSide, endSide, getNonDeletedElements());
    if (binding) handleUpdateElementWithCollaboration(arrow.id, binding);
  };

  /** 用文本工具点击画布：创建文字元素并立即进入编辑 */
  const createTextAt = (sceneCoords: PointerCoords) => {
    const seed = Math.floor(Math.random() * 2000);
    const element = createText(
      sceneCoords.x,
      sceneCoords.y,
      DEFAULT_TEXT_WIDTH,
      DEFAULT_TEXT_HEIGHT,
      { seed, text: '' },
    );
    handleAddElementWithCollaboration(element);
    setSelectedElementIds({ [element.id]: true });
    // 文本属于一次性操作，输入完回到选择工具
    setCurrentTool('selection');
    // 等元素进入 store 后再打开编辑器
    requestAnimationFrame(() =>
      openTextEditor(element as ExcalidrawTextElement),
    );
  };

  // 计算当前光标样式
  const getCursorStyle = () => {
    if (panInfo || isSpacePressed) {
      return 'grabbing';
    }

    if (dragInfo) {
      return 'move';
    }

    if (currentTool === 'hand' || isSpacePressed) {
      return 'grab';
    }

    if (currentTool === 'selection') {
      return 'default';
    }

    return 'crosshair';
  };

  /** 打开文本编辑器，并把编辑器定位到元素所在屏幕位置 */
  const openTextEditor = (element: ExcalidrawTextElement) => {
    const canvasRect = canvasRef.current?.getBoundingClientRect();
    if (!canvasRect) return;

    // 这里保存的是相对画布元素左上角的位置，屏幕偏移由 TextEditor 统一加上
    const x = element.x * zoom.value + scrollX;
    const y = element.y * zoom.value + scrollY;
    const width = Math.max(element.width * zoom.value, 60);
    const height = Math.max(element.height * zoom.value, 24);

    setEditingText({
      element,
      inputValue: element.text || '',
      x,
      y,
      width,
      height,
    });
  };

  // 处理双击事件，用于编辑文本
  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (hasModalOpen) return;
    if (currentTool === 'polyline') return polyline.finish();
    const { clientX, clientY } = e;
    const sceneCoords = getScenePointerCoords(
      clientX,
      clientY,
      canvasRef,
      scrollX,
      scrollY,
      zoom.value,
    );

    // 检查是否双击了文本元素
    const elements = getNonDeletedElements();

    // 从后往前检查（后添加的元素在上层）
    for (let i = elements.length - 1; i >= 0; i--) {
      const element = elements[i];
      if (
        element.type === 'text' &&
        !element.locked && elementContainsPoint(element, sceneCoords.x, sceneCoords.y)
      ) {
        // 开始编辑文本
        openTextEditor(element as ExcalidrawTextElement);

        break;
      }
    }
  };

  // 处理右键点击事件
  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (hasModalOpen) return;
    e.preventDefault(); // 阻止默认右键菜单
    if (!editingText && polyline.finishOnContextMenu()) return;

    // 获取鼠标在屏幕上的位置
    const { clientX, clientY } = e;

    // 获取鼠标在画布上的位置（考虑滚动和缩放）
    const sceneCoords = getScenePointerCoords(
      clientX,
      clientY,
      canvasRef,
      scrollX,
      scrollY,
      zoom.value,
    );

    // 打开上下文菜单
    setContextMenu({
      isOpen: true,
      position: { x: clientX, y: clientY },
      canvasCoords: { x: sceneCoords.x, y: sceneCoords.y },
    });
  };

  // 关闭上下文菜单
  const closeContextMenu = () => {
    setContextMenu((prev) => ({ ...prev, isOpen: false }));
  };

  // ---- 图片上传 / 粘贴（抽为独立 hook） ----
  useImageHandling({
    width,
    height,
    scrollX,
    scrollY,
    zoomValue: zoom.value,
    contextMenuCoords: contextMenu.canvasCoords,
    contextMenuOpen: contextMenu.isOpen,
    addElement,
    setSelectedElementIds,
    cursorPositionRef: lastCursorPositionRef,
  });

  useEffect(() => {
    // 添加重置拖拽状态的事件监听器
    const handleResetDragState = () => {
      setDragInfo(null);
      setResizeInfo(null);
      setPanInfo(null);
      setSelectionBox(null);
      stopRecordingHistory();
    };

    document.addEventListener('reset-drag-state', handleResetDragState);

    return () => {
      document.removeEventListener('reset-drag-state', handleResetDragState);
    };
  }, [
    setSelectionBox,
    setPanInfo,
    stopRecordingHistory,
    setResizeInfo,
    setDragInfo,
  ]);

  useEffect(() => setBindingHighlightId(null), [currentTool, activeBoardId]);
  const editingArrowId = creatingElement?.type === 'arrow' ? creatingElement.elementId :
    resizeInfo?.element.type === 'arrow' ? resizeInfo.element.id : null;
  const editingArrow = editingArrowId && useCanvasStore.getState().scene.getElementById(editingArrowId);
  const { startEl, endEl, startSide, endSide } = editingArrow ? arrowTargets(editingArrow, creatingElement ?? undefined) : { startEl: null, endEl: null };
  const preview = useMemo(() => planBinding(startEl, endEl, startSide, endSide, getNonDeletedElements()),
    [startEl, endEl, startSide, endSide, getNonDeletedElements]);
  const hovered = bindingHighlightId && useCanvasStore.getState().scene.getElementById(bindingHighlightId);
  const selectedArrow = selectedElements.length === 1 && selectedElements[0].type === 'arrow' ? selectedElements[0] : null;
  const bound = selectedArrow?.startBinding && selectedArrow.endBinding;
  const hint = editingArrow
    ? preview ? '松开绑定' : !startEl ? '起点未连接' : endEl && endEl !== startEl ? '无法连接，请换一个连接点' : '拖到另一个图形上'
    : hovered ? '可连接 · 拖到另一个图形' : selectedArrow ? bound ? '已绑定 · 移动图形时跟随' : '未绑定 · 两端需连接不同图形' : '';
  const marks = preview ?? (!editingArrow && !hovered && bound ? selectedArrow : null);
  const candidates = editingArrow ? [startEl, endEl !== startEl && endEl] : [hovered];

  return (
    <>
      <div
        ref={canvasSurfaceRef}
        className={
          chatOpen && fullWidth >= 900 ? 'lk-canvas-docked' : undefined
        }
        style={{
          position: 'relative',
          width,
          height: '100%',
          overflow: 'hidden',
          backgroundColor: resolveCanvasBackground(viewBackgroundColor),
          touchAction: 'none', // 阻止浏览器处理触摸事件
        }}
      >
        <Toolbar
          onOpenCollaborationDialog={() => setShowCollaborationDialog(true)}
          collaborationSession={collaborationSession}
          onOpenAIDialog={() => {
            setChatLoaded(true);
            setChatOpen((value) => !value);
          }}
          onOpenModelSettings={openModelSettings}
          onOpenVoiceSettings={() => {
            setShowAIDialog(false);
            setShowVoiceSettings(true);
          }}
          onOpenShortcuts={() => setShowShortcuts(true)}
          boardSwitcher={
            <BoardSwitcher
              onBeforeSwitch={persistCurrentBoard}
              onSwitch={switchToBoard}
              onOpenChange={setBoardMenuOpen}
            />
          }
        />
        {/* 比例尺组件 */}
        {showRulers && (
          <ScaleRuler
            width={width}
            height={height}
            zoom={zoom.value}
            scrollX={scrollX}
            scrollY={scrollY}
            unit={rulerUnit}
          />
        )}

        <canvas
          ref={canvasRef}
          style={{
            cursor: getCursorStyle(),
            width,
            height,
            display: 'block',
          }}
          onContextMenu={handleContextMenu}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => setBindingHighlightId(null)}
          onDoubleClick={handleDoubleClick}
        />

        {polyline.overlay}
        {hint && currentTool !== 'polyline' && !hasModalOpen && <>
          <svg aria-hidden="true" width="100%" height="100%" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
            <g transform={`translate(${scrollX} ${scrollY}) scale(${zoom.value})`} strokeWidth={2 / zoom.value}>
              {candidates.map(target => target && <g key={target.id} stroke="#6366f1" fill="var(--lk-surface-raised)">
                {portSides.map(side => {
                  const [left, top] = edgePoint(target, side);
                  return <circle key={side} cx={left} cy={top} r={4 / zoom.value} />;
                })}
              </g>)}
              {marks?.points?.map(([left, top], index, points) => (index === 0 || index === points.length - 1) &&
                <circle key={index} cx={marks.x + left} cy={marks.y + top} r={5 / zoom.value} fill="#15976d" stroke="white" />)}
            </g>
          </svg>
          <div role="status" className={`lk-binding-hint${marks ? ' is-bound' : ''}`}>{hint}</div>
        </>}
        {/* 选择框覆盖层 */}
        {selectionBox && (
          <SelectionOverlay
            selectionBox={selectionBox}
            zoom={zoom.value}
            scrollX={scrollX}
            scrollY={scrollY}
          />
        )}

        {/* 文本编辑器 */}
        {editingText && (
          <TextEditor
            editingText={editingText}
            canvasRef={canvasRef}
            handleTextInputChange={handleTextInputChange}
            handleTextInputBlur={handleTextInputBlur}
            handleTextInputKeyDown={handleTextInputKeyDown}
          />
        )}

        {/* 样式编辑面板 */}
        {showStylePanel && selectedElements.length > 0 && !boardMenuOpen && (
          <StylePanel
            selectedElements={selectedElements}
            onClose={handleCloseStylePanel}
            updateElement={handleUpdateElementWithCollaboration}
            startRecordingHistory={startRecordingHistory}
            stopRecordingHistory={stopRecordingHistory}
          />
        )}

        {/* 协同编辑相关组件 */}
        {showCollaborationDialog && (
          <CollaborationDialog
            onClose={handleCloseCollaborationDialog}
            onJoinRoom={handleJoinRoom}
          />
        )}

        {/* 协同状态栏 */}
        {collaborationSession && (
          <CollaborationStatusBar
            session={collaborationSession}
            onLeaveRoom={handleLeaveRoom}
          />
        )}

        {/* 协作者光标 */}
        {collaborationSession && (
          <CollaborationCursors
            users={collaborationSession.connectedUsers}
            currentUserId={collaborationSession.userId}
            zoom={zoom.value}
            scrollX={scrollX}
            scrollY={scrollY}
          />
        )}

        {/* 自动保存状态 */}
        {/* 底部右侧状态区：保存状态与缩放控件同排，由 flex 排布避免互相挤占 */}
        <div className="lk-canvas-statusbar" data-lk-floating>
          <div className="lk-save-status-wrap">
            <SaveStatus state={saveState} savedAt={savedAt} error={saveError} />
          </div>
          <ZoomControl getViewport={getViewportSize} />
        </div>

        {/* 快捷键说明 */}
        <ShortcutHelp
          open={showShortcuts}
          onClose={() => setShowShortcuts(false)}
        />

        {/* 添加上下文菜单 */}
        <ContextMenu
          isOpen={contextMenu.isOpen}
          onClose={closeContextMenu}
          position={contextMenu.position}
          canvasCoords={contextMenu.canvasCoords}
        />

        {/* AI 逐帧绘制：笔尖与播放面板 */}
        {framePlayback.hasSession && (
          <PenOverlay
            pen={framePlayback.pen}
            zoom={zoom.value}
            scrollX={scrollX}
            scrollY={scrollY}
            label={framePlayback.state.actionText || undefined}
          />
        )}
        {(classic || !chatLoaded) && framePlayback.hasSession && (
          <PlaybackPanel
            plan={framePlayback.plan}
            state={framePlayback.state}
            isLoading={framePlayback.isLoading}
            onPlay={framePlayback.play}
            onPause={framePlayback.pause}
            onNext={framePlayback.next}
            onSpeedChange={framePlayback.setSpeed}
            onCancelCheck={framePlayback.cancelCritic}
            isChecking={framePlayback.isCritiquing}
            onSeek={framePlayback.seek}
            onSeekCommit={framePlayback.seekCommit}
            onCancel={framePlayback.cancel}
            onRollback={framePlayback.rollback}
            onCommit={framePlayback.commit}
            onFollowUp={framePlayback.followUp}
            feedback={framePlayback.feedback}
            onRegenerate={
              framePlayback.canRegenerate ? framePlayback.regenerate : undefined
            }
            canRegenerate={framePlayback.canRegenerate}
            onClose={framePlayback.close}
          />
        )}

        {showAIDialog && (
          <Suspense fallback={null}>
            <AIDialog
              open={showAIDialog}
              onClose={() => setShowAIDialog(false)}
              collaborationSession={collaborationSession}
              collaborationService={collaborationService}
              onStartFrameByFrame={(prompt, ids) => {
                setClassic(true);
                setChatOpen(false);
                void framePlayback.start(prompt, ids);
              }}
              frameError={framePlayback.error}
              onOpenModelSettings={openModelSettings}
            />
          </Suspense>
        )}

        {/* 模型设置：全局配置，从设置入口或未配置时进入 */}
        <Modal
          open={showVoiceSettings}
          onClose={() => setShowVoiceSettings(false)}
          title="语音输入"
          width={560}
          footer={
            <button
              type="button"
              className="lk-btn lk-btn-primary"
              onClick={() => setShowVoiceSettings(false)}
            >
              完成
            </button>
          }
        >
          <VoiceSettings />
        </Modal>

        <ModelSettings
          open={showModelSettings}
          onClose={() => setShowModelSettings(false)}
        />
      </div>
      {chatLoaded && (
        <Suspense fallback={null}>
          <div
            style={{ '--chat-width': `${chatWidth}px` } as React.CSSProperties}
          >
            <ChatSidebar
              key={activeBoardId}
              boardId={activeBoardId}
              open={chatOpen}
              configuring={showModelSettings || showVoiceSettings}
              classic={classic}
              playback={framePlayback}
              onClose={() => setChatOpen(false)}
              onResize={setPanelWidth}
              onSettings={openModelSettings}
              onLegacy={() => setShowAIDialog(true)}
              onStart={() => setClassic(false)}
            />
          </div>
        </Suspense>
      )}
    </>
  );
};
