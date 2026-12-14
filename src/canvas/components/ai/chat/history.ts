import { useEffect, useState } from 'react';
import { newThread, type Thread } from './thread';

interface Title {
  id: string;
  boardId: string;
  title: string;
  updated: number;
}

let database: Promise<IDBDatabase> | undefined;
function openHistory() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('linkt-chat', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('titles', {
        keyPath: 'id',
      });
      store.createIndex('board', 'boardId');
      request.result.createObjectStore('threads', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

function read<Value>(request: IDBRequest<Value>) {
  return new Promise<Value>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function loadThread(id: string) {
  const store = (await openHistory())
    .transaction('threads')
    .objectStore('threads');
  return read<Thread | undefined>(store.get(id));
}

async function saveThread(thread: Thread, title: Title) {
  const transaction = (await openHistory()).transaction(
    ['threads', 'titles'],
    'readwrite',
  );
  transaction.objectStore('threads').put(thread);
  transaction.objectStore('titles').put(title);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export function useHistory(boardId: string) {
  const [thread, setThread] = useState(() => newThread(boardId));
  const [titles, setTitles] = useState<Title[]>([]);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      const store = (await openHistory())
        .transaction('titles')
        .objectStore('titles');
      const entries: Title[] = await read(store.index('board').getAll(boardId));
      entries.sort((left, right) => right.updated - left.updated);
      const latest = entries.length ? await loadThread(entries[0].id) : null;
      if (cancelled) return;
      if (latest?.boardId === boardId) setThread(latest);
      setTitles(entries);
    };
    void restore()
      .catch(() => setFailed(true))
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [boardId]);
  useEffect(() => {
    if (!ready || !thread.turns.length || failed) return;
    const title = {
      id: thread.id,
      boardId,
      title: thread.turns[0].prompt.slice(0, 50),
      updated: Date.now(),
    };
    setTitles((current) => [
      title,
      ...current.filter((item) => item.id !== title.id),
    ]);
    void saveThread(thread, title).catch(() => setFailed(true));
  }, [ready, boardId, thread, failed]);
  const switchThread = async (id?: string) => {
    if (!ready) return;
    setReady(false);
    try {
      const next = id ? await loadThread(id) : newThread(boardId);
      if (next?.boardId === boardId) setThread(next);
    } catch {
      setFailed(true);
    } finally {
      setReady(true);
    }
  };
  return { thread, setThread, switchThread, titles, ready, failed };
}
