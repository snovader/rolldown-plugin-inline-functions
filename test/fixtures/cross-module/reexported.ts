import { checked, described, scaled } from './barrel.ts';
import { floor, DOUBLE } from './constants.ts';

export function doubled(value: number): number {
    return scaled(value, DOUBLE, floor);
}

export function check(value: number): number {
    return checked(value) + 1;
}

export function describe(value: number): string {
    return described(value) + '!';
}
