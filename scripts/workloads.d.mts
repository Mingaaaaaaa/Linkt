export function rng(seed: number): () => number;
export function makeScene(n: number, options?: { seed?: number; spread?: number }): any[];
export function makeProbes(elements: any[], count?: number, seed?: number): [number, number][];
export function countingContext(): { ctx: any; stats: Record<string, number> };
export function timer(): () => number;
export function timeIt(fn: () => unknown, options?: { iter?: number; samples?: number }): number;
