const SIZE = 4;

/* @inline */
function scale(value: number, size: number): number {
    return arguments.length * value * size;
}

export function scaled(value: number): number {
    return scale(value, SIZE);
}
