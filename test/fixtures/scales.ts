const DOUBLE = 2;
const TRIPLE = 3;

/* @inline */
function scaled(value: number, factor: number): number {
    return value * factor;
}

export function doubled(value: number): number {
    return scaled(value, DOUBLE);
}

export function tripled(value: number): number {
    return scaled(value, TRIPLE);
}
