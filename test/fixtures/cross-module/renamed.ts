import { floor, DOUBLE } from './constants.ts';
import { scaled as scale, checked as verified } from './helpers.ts';

export function doubled(value: number): number {
    return scale(value, DOUBLE, floor);
}

export function check(value: number): number {
    return verified(value) + 1;
}
