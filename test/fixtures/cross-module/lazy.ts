import { loadInt32 } from './loads.ts';

export function first(bytes: Uint8Array): number {
    return loadInt32(bytes, 0);
}

// A caller in a chunk of its own, so that the marked functions get a third,
// whose file name has a hash
export async function read(bytes: Uint8Array, offset: number): Promise<number> {
    const reads = await import('./reads.ts');
    return reads.readInt32(bytes, offset);
}
