import describedValue from './helpers.ts';

export function describe(value: number): string {
    return describedValue(value) + '!';
}
