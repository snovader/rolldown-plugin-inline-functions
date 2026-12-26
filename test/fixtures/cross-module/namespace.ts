import { floor, DOUBLE } from './constants.ts';
import * as helpers from './helpers.ts';

export function doubled(value: number): number {
    return helpers.scaled(value, DOUBLE, floor);
}

export function check(value: number): number {
    return helpers.checked(value) + 1;
}
