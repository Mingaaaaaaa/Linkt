import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  cloneElements,
  pushSnapshot
} from "../canvas/core/history.mjs";
import { Scene } from "../canvas/Scene.mjs";
const HISTORY_LIMIT = 100;
const initialScene = new Scene();
const storedElements = [];
const gate = {
  suspended: false,
  dirty: false,
  write: (name, value) => localStorage.setItem(name, JSON.stringify(value))
};
const storage = {
  getItem: (name) => {
    const raw = localStorage.getItem(name);
    return raw ? JSON.parse(raw) : null;
  },
  setItem: (name, value) => {
    if (gate.suspended) {
      gate.dirty = true;
      return;
    }
    gate.write(name, value);
  },
  removeItem: (name) => localStorage.removeItem(name)
};
let txDepth = 0;
const tx = (fn) => {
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
        showGrid
      } = useCanvasStore.getState();
      gate.write("canvas-storage", {
        state: {
          viewBackgroundColor,
          zoom,
          currentTool,
          scrollX,
          scrollY,
          showGrid
        },
        version: 0
      });
    } else if (txDepth === 0) {
      gate.suspended = false;
    }
  }
};
const snapshot = (state) => pushSnapshot(state.undoStack, state.elements, HISTORY_LIMIT);
const useCanvasStore = create()(
  persist(
    (set, get) => ({
      viewBackgroundColor: "#f8f9fa",
      zoom: { value: 1 },
      offsetLeft: 0,
      offsetTop: 0,
      width: window.innerWidth,
      height: window.innerHeight - 60,
      selectedElementIds: {},
      scrollX: 0,
      scrollY: 0,
      currentTool: "line",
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
      addElementQuiet: (element) => {
        const { scene } = get();
        const before = scene.getElements();
        scene.addElement({
          ...element,
          version: element.version ?? 1,
          lastModified: element.lastModified || Date.now()
        });
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() });
      },
      updateElementQuiet: (elementId, updates) => {
        const { scene } = get();
        const element = scene.getElementById(elementId);
        if (!element) return;
        scene.updateElement(elementId, {
          ...updates,
          version: updates.version ?? (element.version || 1) + 1,
          lastModified: Date.now()
        });
        set({ scene, elements: scene.getElements() });
      },
      deleteElementQuiet: (elementId) => {
        const { scene } = get();
        const before = scene.getElements();
        scene.deleteElement(elementId);
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() });
      },
      beginHistoryBatch: () => {
        const { elements, undoStack } = get();
        set({
          undoStack: pushSnapshot(undoStack, elements, HISTORY_LIMIT),
          isCurrentlyRecording: true
        });
      },
      endHistoryBatch: () => set({ isCurrentlyRecording: false, redoStack: [] }),
      startRecordingHistory: () => {
        const { elements, undoStack } = get();
        set({
          undoStack: pushSnapshot(undoStack, elements, HISTORY_LIMIT),
          redoStack: [],
          isCurrentlyRecording: true
        });
      },
      stopRecordingHistory: () => set({ isCurrentlyRecording: false }),
      clearRedoStack: () => set({ redoStack: [] }),
      setCurrentTool: (tool) => set({ currentTool: tool }),
      setSelectedElementIds: (elementIds) => set({ selectedElementIds: elementIds }),
      setZoom: (zoomValue) => set({ zoom: { value: zoomValue } }),
      setScrollPosition: (scrollX, scrollY) => set({ scrollX, scrollY }),
      setViewBackgroundColor: (color) => set({ viewBackgroundColor: color }),
      addElement: (element) => {
        const state = get();
        const undoStack = snapshot(state);
        const { scene } = state;
        const before = scene.getElements();
        scene.addElement({
          ...element,
          version: element.version ?? 1,
          lastModified: Date.now()
        });
        if (scene.getElements() === before) return;
        set({
          scene,
          elements: scene.getElements(),
          undoStack,
          redoStack: undoStack === state.undoStack ? state.redoStack : []
        });
      },
      updateElement: (elementId, updates) => {
        const { scene } = get();
        const element = scene.getElementById(elementId);
        if (!element) return;
        const nextVersion = updates.version ?? (element ? (element.version || 1) + 1 : 1);
        scene.updateElement(elementId, {
          ...updates,
          version: nextVersion,
          lastModified: updates.lastModified || Date.now()
        });
        set({ scene, elements: scene.getElements() });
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
            version: changes.version ?? (element ? (element.version || 1) + 1 : 1),
            lastModified: Date.now()
          });
        }
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() });
      },
      deleteElement: (elementId) => {
        const state = get();
        const undoStack = snapshot(state);
        const { scene } = state;
        const before = scene.getElements();
        scene.deleteElement(elementId);
        if (scene.getElements() === before) return;
        set({
          scene,
          elements: scene.getElements(),
          undoStack,
          redoStack: undoStack === state.undoStack ? state.redoStack : []
        });
      },
      replaceAllElements: (elements) => {
        const { scene } = get();
        const before = scene.getElements();
        scene.replaceAllElements(elements);
        if (scene.getElements() === before) return;
        set({ scene, elements: scene.getElements() });
      },
      // 整体替换并记录一个可撤销点（打开文件等批量操作）
      replaceAllElementsWithHistory: (elements) => {
        const {
          beginHistoryBatch,
          endHistoryBatch,
          replaceAllElements,
          setSelectedElementIds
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
        const lastState = undoStack[undoStack.length - 1];
        const current = elements;
        scene.replaceAllElements(cloneElements(lastState.elements), {
          keepDeleted: true
        });
        set({
          undoStack: undoStack.slice(0, -1),
          redoStack: [...redoStack, { elements: cloneElements(current) }],
          elements: scene.getElements(),
          scene
        });
      },
      redo: () => {
        const { undoStack, redoStack, elements, scene } = get();
        if (redoStack.length === 0) return;
        const nextState = redoStack[redoStack.length - 1];
        const current = elements;
        scene.replaceAllElements(cloneElements(nextState.elements), {
          keepDeleted: true
        });
        set({
          undoStack: [...undoStack, { elements: cloneElements(current) }],
          redoStack: redoStack.slice(0, -1),
          elements: scene.getElements(),
          scene
        });
      },
      getElements: () => get().scene.getElements(),
      getNonDeletedElements: () => get().scene.getNonDeletedElements(),
      setShowGrid: (showGrid) => set({ showGrid }),
      showRulers: false,
      rulerUnit: "px",
      toggleRulers: () => set((state) => ({ showRulers: !state.showRulers })),
      setRulerUnit: (unit) => set({ rulerUnit: unit })
    }),
    {
      name: "canvas-storage",
      storage,
      partialize: (state) => ({
        // 元素由「多画板」负责持久化，这里只保留视图状态
        viewBackgroundColor: state.viewBackgroundColor,
        zoom: state.zoom,
        currentTool: state.currentTool,
        scrollX: state.scrollX,
        scrollY: state.scrollY,
        showGrid: state.showGrid
      })
    }
  )
);
export {
  tx,
  useCanvasStore
};
