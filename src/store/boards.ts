import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ExcalidrawElement } from '../canvas/types';

/**
 * 多画板：每个画板是一份独立的内容（元素 + 画布外观）。
 * 与「当前视图」（缩放、滚动、工具）分离存储，切换画板时视图保留。
 */

export interface Board {
  id: string;
  name: string;
  elements: ExcalidrawElement[];
  viewBackgroundColor: string;
  createdAt: number;
  updatedAt: number;
}

/** 单个画板内容的存储键前缀 */
const CONTENT_PREFIX = 'linkt-board-content-';
/** 画板列表的存储键 */
const BOARDS_KEY = 'linkt-boards';
const ACTIVE_KEY = 'linkt-active-board';

interface BoardStore {
  boards: Board[];
  activeBoardId: string;
  /** 切换/加载标记，供 Canvas 感知 */
  switchBoard: (id: string) => void;
  createBoard: (name?: string) => string;
  renameBoard: (id: string, name: string) => void;
  deleteBoard: (id: string) => void;
  duplicateBoard: (id: string) => void;
  /** 把当前画布元素写回激活的画板（节流调用） */
  saveActiveBoard: (elements: ExcalidrawElement[], bg: string) => void;
  /** 读取某个画板的元素 */
  loadBoard: (id: string) => ExcalidrawElement[];
}

const newId = () =>
  `board-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const readContent = (id: string): ExcalidrawElement[] => {
  try {
    const raw = localStorage.getItem(`${CONTENT_PREFIX}${id}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeContent = (id: string, elements: ExcalidrawElement[]) => {
  try {
    // 只存非删除元素，减少体积
    localStorage.setItem(
      `${CONTENT_PREFIX}${id}`,
      JSON.stringify(elements.filter((el) => !el.isDeleted)),
    );
  } catch (error) {
    console.error('保存画板内容失败:', error);
  }
};

/**
 * 首次使用：把旧版单画布数据迁移成「画板 1」。
 */
const migrateLegacy = (): Board[] => {
  const id = newId();
  const now = Date.now();
  let elements: ExcalidrawElement[] = [];
  let bg = '#f8f9fa';
  try {
    const legacy = localStorage.getItem('canvas-storage');
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (Array.isArray(parsed?.state?.elements)) {
        elements = parsed.state.elements;
        bg = parsed.state.viewBackgroundColor ?? bg;
      }
    }
  } catch {
    // 旧数据损坏时当作空画板
  }
  writeContent(id, elements);
  return [
    {
      id,
      name: '我的画板',
      elements: [],
      viewBackgroundColor: bg,
      createdAt: now,
      updatedAt: now,
    },
  ];
};

export const useBoardStore = create<BoardStore>()(
  persist(
    (set, get) => ({
      boards: [],
      activeBoardId: '',

      switchBoard: (id) => {
        if (id === get().activeBoardId) return;
        if (!get().boards.some((b) => b.id === id)) return;
        set({ activeBoardId: id });
        localStorage.setItem(ACTIVE_KEY, id);
      },

      createBoard: (name) => {
        const id = newId();
        const now = Date.now();
        const board: Board = {
          id,
          name: name?.trim() || `画板 ${get().boards.length + 1}`,
          elements: [],
          viewBackgroundColor: '',
          createdAt: now,
          updatedAt: now,
        };
        set((state) => ({
          boards: [...state.boards, board],
          activeBoardId: id,
        }));
        localStorage.setItem(ACTIVE_KEY, id);
        writeContent(id, []);
        return id;
      },

      renameBoard: (id, name) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        set((state) => ({
          boards: state.boards.map((b) =>
            b.id === id ? { ...b, name: trimmed, updatedAt: Date.now() } : b,
          ),
        }));
      },

      deleteBoard: (id) => {
        const { boards, activeBoardId } = get();
        if (boards.length <= 1) return; // 至少保留一个画板
        const remaining = boards.filter((b) => b.id !== id);
        localStorage.removeItem(`${CONTENT_PREFIX}${id}`);
        const nextActive =
          id === activeBoardId ? remaining[0].id : activeBoardId;
        set({ boards: remaining, activeBoardId: nextActive });
        localStorage.setItem(ACTIVE_KEY, nextActive);
      },

      duplicateBoard: (id) => {
        const source = get().boards.find((b) => b.id === id);
        if (!source) return;
        const newBoardId = newId();
        const now = Date.now();
        const copy: Board = {
          ...source,
          id: newBoardId,
          name: `${source.name} 副本`,
          createdAt: now,
          updatedAt: now,
        };
        writeContent(newBoardId, readContent(id));
        set((state) => ({
          boards: [...state.boards, { ...copy, name: copy.name }],
          activeBoardId: newBoardId,
        }));
        localStorage.setItem(ACTIVE_KEY, newBoardId);
      },

      saveActiveBoard: (elements, bg) => {
        const { activeBoardId } = get();
        if (!activeBoardId) return;
        writeContent(activeBoardId, elements);
        set((state) => ({
          boards: state.boards.map((b) =>
            b.id === activeBoardId
              ? { ...b, viewBackgroundColor: bg, updatedAt: Date.now() }
              : b,
          ),
        }));
      },

      loadBoard: (id) => readContent(id),
    }),
    {
      name: BOARDS_KEY,
      partialize: (state) => ({
        boards: state.boards.map((b) => ({ ...b, elements: [] })),
        activeBoardId: state.activeBoardId,
      }),
      onRehydrateStorage: () => () => {
        queueMicrotask(() => {
          ensureInitialBoards();
        });
      },
    },
  ),
);

/** 显式写入画板列表（初始化阶段 persist 不会自动写） */
const persistBoards = (boards: Board[], activeBoardId: string) => {
  localStorage.setItem(
    BOARDS_KEY,
    JSON.stringify({
      state: {
        boards: boards.map((b) => ({ ...b, elements: [] })),
        activeBoardId,
      },
      version: 0,
    }),
  );
};

/** 确保首次运行或持久化数据损坏时始终存在至少一个可用画板 */
const ensureInitialBoards = () => {
  const state = useBoardStore.getState();
  if (state.boards.length === 0) {
    const boards = migrateLegacy();
    const storedActive = localStorage.getItem(ACTIVE_KEY);
    const activeBoardId =
      boards.find((b) => b.id === storedActive)?.id ?? boards[0].id;
    useBoardStore.setState({ boards, activeBoardId });
    localStorage.setItem(ACTIVE_KEY, activeBoardId);
    persistBoards(boards, activeBoardId);
    return;
  }
  if (!state.boards.some((b) => b.id === state.activeBoardId)) {
    const storedActive = localStorage.getItem(ACTIVE_KEY);
    const activeBoardId =
      state.boards.find((b) => b.id === storedActive)?.id ?? state.boards[0].id;
    useBoardStore.setState({ activeBoardId });
    localStorage.setItem(ACTIVE_KEY, activeBoardId);
    persistBoards(state.boards, activeBoardId);
    return;
  }
  if (localStorage.getItem(ACTIVE_KEY) !== state.activeBoardId) {
    localStorage.setItem(ACTIVE_KEY, state.activeBoardId);
  }
};

ensureInitialBoards();

/** 当前画板 */
export const getActiveBoard = (): Board | undefined => {
  const { boards, activeBoardId } = useBoardStore.getState();
  return boards.find((b) => b.id === activeBoardId);
};
