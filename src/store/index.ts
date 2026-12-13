import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  cloneElements,
  type HistoryEntry,
  pushSnapshot,
} from '../canvas/core/history';
import { Scene } from '../canvas/Scene';
import type {
  AppState,
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
  ToolType,
} from '../canvas/types';

/** Undo depth. Snapshots are element-array copies, so the cap bounds memory. */
const HISTORY_LIMIT = 100;

export type RulerUnit = 'px' | 'cm' | 'mm' | 'in';

interface CanvasStore extends AppState {
  scene: Scene;
  elements: ExcalidrawElement[];
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  isCurrentlyRecording: boolean;

  setCurrentTool: (tool: ToolType) => void;
  setSelectedElementIds: (elementIds: Record<string, boolean>) => void;
  setZoom: (zoom: number) => void;
  setScrollPosition: (scrollX: number, scrollY: number) => void;
  setViewBackgroundColor: (color: string) => void;

  addElement: (element: ExcalidrawElement) => void;
  updateElement: (
    elementId: string,
    updates: Partial<ExcalidrawElement>,
  ) => void;
  /** Applies several element updates with a single store publish. */
  updateElements: (
    updates: Array<{ id: string; changes: Partial<ExcalidrawElement> }>,
  ) => void;
  deleteElement: (elementId: string) => void;
  replaceAllElements: (elements: ExcalidrawElement[]) => void;
  /** 可撤销地整体替换画布内容（打开文件等） */
  replaceAllElementsWithHistory: (elements: ExcalidrawElement[]) => void;
  /** 清空画布（可撤销） */
  clearCanvas: () => void;

  undo: () => void;
  redo: () => void;
  startRecordingHistory: () => void;
  stopRecordingHistory: () => void;
  clearRedoStack: () => void;

  // ---- AI frame-by-frame support (feature branch API) ----
  /** Mutations that must not create an undo point (one history entry covers the plan). */
  addElementQuiet: (element: ExcalidrawElement) => void;
  updateElementQuiet: (
    elementId: string,
    updates: Partial<ExcalidrawElement>,
  ) => void;
  deleteElementQuiet: (elementId: string) => void;
  /** Group a run of operations into a single undo entry. */
  beginHistoryBatch: () => void;
  endHistoryBatch: () => void;
  /**
   * 直接把一份快照压入撤销栈。
   * 用于「事后补记」：例如拖动 AI 进度条已经改过画布，松手时把拖动前的状态记下来。
   */
  pushHistorySnapshot: (elements: ExcalidrawElement[]) => void;

  getElements: () => readonly ExcalidrawElement[];
  getNonDeletedElements: () => readonly NonDeletedExcalidrawElement[];

  setShowGrid: (showGrid: boolean) => void;

  showRulers: boolean;
  rulerUnit: RulerUnit;
  toggleRulers: () => void;
  setRulerUnit: (unit: RulerUnit) => void;
}

const initialScene = new Scene();

// 从本地存储中获取元素
// 画布内容改由「多画板」负责加载（src/store/boards.ts），
// 这里不再从旧的单画布存储恢复，避免两套数据互相覆盖。
const storedElements: ExcalidrawElement[] = [];

/**
 * Persistence control.
 *
 * zustand's `persist` middleware re-serialises the WHOLE scene
 * (`JSON.stringify` + synchronous `localStorage.setItem`) on every `set()`.
 * A single gesture publishes state several times, so at 3000 elements that is
 * several multi-megabyte writes per click. The storage below is a gate: while a
 * transaction is open, writes are only recorded as pending and flushed once at
 * the end (the middleware captured this object at construction, so the gate must
 * live inside it rather than being swapped).
 */
const gate = {
  suspended: false,
  dirty: false,
  write: (name: string, value: unknown) =>
    localStorage.setItem(name, JSON.stringify(value)),
};

const storage = {
  getItem: (name: string) => {
    const raw = localStorage.getItem(name);
    return raw ? JSON.parse(raw) : null;
  },
  setItem: (name: string, value: unknown) => {
    if (gate.suspended) {
      gate.dirty = true;
      return;
    }
    gate.write(name, value);
  },
  removeItem: (name: string) => localStorage.removeItem(name),
};

/**
 * Runs `fn` with persistence suspended; writes the scene once when the outermost
 * transaction ends. Nested calls join the outermost transaction.
 */
let txDepth = 0;

export const tx = <T>(fn: () => T): T => {
  if (txDepth === 0) {
    gate.suspended = true;
    gate.dirty = false;
  }
  txDepth++;
  try {
    return fn();
  } finally {
    txDepth--;
    if (txDepth === 0 && gate.dirty) {
      gate.dirty = false;
      gate.suspended = false;
      const {
        viewBackgroundColor,
        zoom,
        currentTool,
        scrollX,
        scrollY,
        showGrid,
      } = useCanvasStore.getState();
      gate.write('canvas-storage', {
        state: {
          viewBackgroundColor,
          zoom,
          currentTool,
          scrollX,
          scrollY,
          showGrid,
        },
        version: 0,
      });
    } else if (txDepth === 0) {
      gate.suspended = false;
    }
  }
};

/** Pushes a snapshot of `elements` unless one is already being recorded. */
const snapshot = (state: {
  elements: ExcalidrawElement[];
  undoStack: HistoryEntry[];
}): HistoryEntry[] =>
  pushSnapshot(state.undoStack, state.elements, HISTORY_LIMIT);

export const useCanvasStore = create<CanvasStore>()(
  persist(
    (set, get) => ({
      viewBackgroundColor: '#f8f9fa',
      zoom: { value: 1 },
      offsetLeft: 0,
      offsetTop: 0,
      width: window.innerWidth,
      height: window.innerHeight - 60,
      selectedElementIds: {},
      scrollX: 0,
      scrollY: 0,
      currentTool: 'line',
      editingElement: null,
      penMode: false,
      penDetected: false,
      exportBackground: true,
      gridSize: 20,
      showGrid: true,

      scene: initialScene,
      elements: storedElements,

      undoStack: [],
      redoStack: [],
      isCurrentlyRecording: false,

      addElementQuiet: (element: ExcalidrawElement) => {
        const { scene } = get();
        const before = scene.getElements();
        scene.addElement({
          ...element,
          version: element.version ?? 1,
          lastModified: element.lastModified || Date.now(),
        });
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() as ExcalidrawElement[] });
      },

      updateElementQuiet: (elementId, updates) => {
        const { scene } = get();
        const element = scene.getElementById(elementId);
        if (!element) return;
        scene.updateElement(elementId, {
          ...updates,
          version: updates.version ?? (element.version || 1) + 1,
          lastModified: Date.now(),
        });
        set({ scene, elements: scene.getElements() as ExcalidrawElement[] });
      },

      deleteElementQuiet: (elementId) => {
        const { scene } = get();
        const before = scene.getElements();
        scene.deleteElement(elementId);
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() as ExcalidrawElement[] });
      },

      beginHistoryBatch: () => {
        const { elements, undoStack } = get();
        set({
          undoStack: pushSnapshot(undoStack, elements, HISTORY_LIMIT),
          isCurrentlyRecording: true,
        });
      },

      endHistoryBatch: () =>
        set({ isCurrentlyRecording: false, redoStack: [] }),

      pushHistorySnapshot: (elements) => {
        set((state) => ({
          undoStack: pushSnapshot(
            state.undoStack,
            cloneElements(elements),
            HISTORY_LIMIT,
          ),
          redoStack: [],
        }));
      },

      startRecordingHistory: () => {
        const { elements, undoStack } = get();
        set({
          undoStack: pushSnapshot(undoStack, elements, HISTORY_LIMIT),
          redoStack: [],
          isCurrentlyRecording: true,
        });
      },

      stopRecordingHistory: () => set({ isCurrentlyRecording: false }),

      clearRedoStack: () => set({ redoStack: [] }),

      setCurrentTool: (tool: ToolType) => set({ currentTool: tool }),

      setSelectedElementIds: (elementIds: Record<string, boolean>) =>
        set({ selectedElementIds: elementIds }),

      setZoom: (zoomValue: number) => set({ zoom: { value: zoomValue } }),

      setScrollPosition: (scrollX: number, scrollY: number) =>
        set({ scrollX, scrollY }),

      setViewBackgroundColor: (color: string) =>
        set({ viewBackgroundColor: color }),

      addElement: (element: ExcalidrawElement) => {
        const state = get();
        // 正在录制某个操作（beginHistoryBatch）时不再单独压栈，
        // 否则一次拖拽会留下多个撤销点。
        const undoStack = state.isCurrentlyRecording
          ? state.undoStack
          : snapshot(state);
        const { scene } = state;
        const before = scene.getElements();
        scene.addElement({
          ...element,
          version: element.version ?? 1,
          lastModified: Date.now(),
        });
        if (scene.getElements() === before) return;
        set({
          scene,
          elements: scene.getElements() as ExcalidrawElement[],
          undoStack,
          redoStack: undoStack === state.undoStack ? state.redoStack : [],
        });
      },

      updateElement: (
        elementId: string,
        updates: Partial<ExcalidrawElement>,
      ) => {
        const { scene } = get();
        const element = scene.getElementById(elementId);
        if (!element) return;
        const nextVersion =
          updates.version ?? (element ? (element.version || 1) + 1 : 1);
        scene.updateElement(elementId, {
          ...updates,
          version: nextVersion,
          lastModified: updates.lastModified || Date.now(),
        });
        set({ scene, elements: scene.getElements() as ExcalidrawElement[] });
      },

      updateElements: (updates) => {
        if (updates.length === 0) return;
        const { scene } = get();
        const before = scene.getElements();
        for (const { id, changes } of updates) {
          const element = scene.getElementById(id);
          if (!element) continue;
          scene.updateElement(id, {
            ...changes,
            version:
              changes.version ?? (element ? (element.version || 1) + 1 : 1),
            lastModified: Date.now(),
          });
        }
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() as ExcalidrawElement[] });
      },

      deleteElement: (elementId: string) => {
        const state = get();
        const undoStack = state.isCurrentlyRecording
          ? state.undoStack
          : snapshot(state);
        const { scene } = state;
        const before = scene.getElements();
        scene.deleteElement(elementId);
        if (scene.getElements() === before) return;
        set({
          scene,
          elements: scene.getElements() as ExcalidrawElement[],
          undoStack,
          redoStack: undoStack === state.undoStack ? state.redoStack : [],
        });
      },

      replaceAllElements: (elements: ExcalidrawElement[]) => {
        const { scene } = get();
        const before = scene.getElements();
        scene.replaceAllElements(elements);
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() as ExcalidrawElement[] });
      },

      // 整体替换并记录一个可撤销点（打开文件等批量操作）
      replaceAllElementsWithHistory: (elements: ExcalidrawElement[]) => {
        const {
          beginHistoryBatch,
          endHistoryBatch,
          replaceAllElements,
          setSelectedElementIds,
        } = get();
        beginHistoryBatch();
        replaceAllElements(elements);
        setSelectedElementIds({});
        endHistoryBatch();
      },

      // 清空画布（可撤销）
      clearCanvas: () => {
        get().replaceAllElementsWithHistory([]);
      },

      undo: () => {
        const { undoStack, redoStack, elements, scene } = get();
        if (undoStack.length === 0) return;
        // Read the snapshot BEFORE publishing the new state: reading `elements`
        // after `set` would fetch the value this same call just wrote.
        const lastState = undoStack[undoStack.length - 1];
        const current = elements;
        // Snapshots keep deleted elements (the original did too: it deep-cloned
        // the whole array, tombstones included), so filtering them out here would
        // make an element that was deleted and re-added vanish after undo+redo.
        // Tombstones are filtered only when rendering/persisting.
        scene.replaceAllElements(cloneElements(lastState.elements), {
          keepDeleted: true,
        });
        set({
          undoStack: undoStack.slice(0, -1),
          redoStack: [...redoStack, { elements: cloneElements(current) }],
          elements: scene.getElements() as ExcalidrawElement[],
          scene,
        });
      },

      redo: () => {
        const { undoStack, redoStack, elements, scene } = get();
        if (redoStack.length === 0) return;
        const nextState = redoStack[redoStack.length - 1];
        const current = elements;
        // Rebuild into a SCENE from a copy, never from the stored snapshot in
        // place: replaceAllElements filters, so re-filtering the stored array
        // would splice into that entry and corrupt the redo stack.
        scene.replaceAllElements(cloneElements(nextState.elements), {
          keepDeleted: true,
        });
        set({
          undoStack: [...undoStack, { elements: cloneElements(current) }],
          redoStack: redoStack.slice(0, -1),
          elements: scene.getElements() as ExcalidrawElement[],
          scene,
        });
      },

      getElements: () => get().scene.getElements(),

      getNonDeletedElements: () => get().scene.getNonDeletedElements(),

      setShowGrid: (showGrid: boolean) => set({ showGrid }),

      showRulers: false,
      rulerUnit: 'px',

      toggleRulers: () => set((state) => ({ showRulers: !state.showRulers })),
      setRulerUnit: (unit) => set({ rulerUnit: unit }),
    }),
    {
      name: 'canvas-storage',
      storage,
      partialize: (state) => ({
        // 元素由「多画板」负责持久化，这里只保留视图状态
        viewBackgroundColor: state.viewBackgroundColor,
        zoom: state.zoom,
        currentTool: state.currentTool,
        scrollX: state.scrollX,
        scrollY: state.scrollY,
        showGrid: state.showGrid,
      }),
    },
  ),
);
