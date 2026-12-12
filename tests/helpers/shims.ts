// Minimal browser shims so application modules can be imported under plain Node
// when the behaviour under test is pure DOM-free logic (no jsdom canvas needed).
// Vitest already provides localStorage and window via the jsdom environment.

class MemoryStorage implements Storage {
  #map = new Map<string, string>();
  get length(): number {
    return this.#map.size;
  }
  clear(): void {
    this.#map.clear();
  }
  getItem(key: string): string | null {
    return this.#map.has(key) ? (this.#map.get(key) as string) : null;
  }
  key(index: number): string | null {
    return [...this.#map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.#map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.#map.set(String(key), String(value));
  }
}

export const installBrowserShims = (): void => {
  if (typeof globalThis.localStorage === "undefined") {
    Object.defineProperty(globalThis, "localStorage", {
      value: new MemoryStorage(),
      configurable: true,
    });
  }
  if (typeof globalThis.window === "undefined") {
    (globalThis as unknown as { window: unknown }).window = globalThis;
  }
};
