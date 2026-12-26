import { floor, DOUBLE } from './constants.ts';
import { checked, scaled } from './helpers.ts';

export function doubled(value: number): number {
    return scaled(value, DOUBLE, floor);
}

export function check(value: number): number {
    return checked(value) + 1;
}
