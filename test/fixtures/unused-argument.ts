import { log } from './log.ts';
import { SIZE } from './logs-on-load.ts';

/* @inline */
function logged(_size: number): number {
    return log.length;
}

export function run(): number {
    return logged(SIZE);
}
