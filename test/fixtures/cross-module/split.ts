import { floor, TRIPLE } from './constants.ts';
import { scaled } from './helpers.ts';

export function tripled(value: number): number {
    return scaled(value, TRIPLE, floor);
}

// A caller in a chunk of its own, which the function isn't in
export async function doubled(value: number): Promise<number> {
    const named = await import('./named.ts');
    return named.doubled(value);
}
