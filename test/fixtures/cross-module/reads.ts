import { assertReadable, loadInt32 } from './loads.ts';

export function readInt32(bytes: Uint8Array, offset: number): number {
    assertReadable(bytes, offset);
    return loadInt32(bytes, offset);
}
