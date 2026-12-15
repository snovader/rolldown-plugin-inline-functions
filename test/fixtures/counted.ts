import { reads, SIZE } from './counter.cjs';

/* @inline */
function doubled(value: number): number {
    return value + value;
}

export function twice(): number {
    return doubled(SIZE);
}

export { reads };
