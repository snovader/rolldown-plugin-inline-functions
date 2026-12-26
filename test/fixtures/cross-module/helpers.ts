// oxlint-disable import/no-default-export -- A default export is one of the ways that a module imports a marked function

const OFFSET = 1;

function shifted(value: number): number {
    return value + OFFSET;
}

/* @inline */
export function scaled(
    value: number,
    factor: number,
    round: (value: number) => number
): number {
    return round(checked(shifted(value)) * factor);
}

/* @noinline */
export function checked(value: number): number {
    if (!Number.isFinite(value)) {
        throw new RangeError(`Expected a finite number, and got ${value}`);
    }
    return value;
}

// @noinline
export default function described(value: number): string {
    return `#${value}`;
}
