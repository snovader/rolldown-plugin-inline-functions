/** How many functions each `@inline` function of a generated module has forward to it */
export const CALLERS = 4;

/** A function without `@inline`, of four lines with the blank one after it */
function plainFunction(index: number): string {
    return `export function plain${index}(left: number, right: number): number {
    const sum = left + right;
    return sum * ${index};
}
`;
}

/** Which comment marks a generated module's functions */
export type Mark = 'inline' | 'noinline';

/**
 * A marked function and its callers, which pass constants and functions. An
 * `@inline` function is copied into them in its module, and a `@noinline`
 * function's calls get their comment in the chunk.
 */
function markedFunction(index: number, mark: Mark): string {
    const callers = Array.from(
        { length: CALLERS },
        (_, caller) =>
            `export function convert${index}By${caller}(value: number): number {
    return convert${index}(value, FACTOR${caller}, ${caller % 2 === 0 ? 'floor' : 'ceil'});
}
`
    );

    return `/* @${mark} */
function convert${index}(value: number, factor: number, round: (value: number) => number): number {
    const product = value * factor;
    return round(product) + factor;
}

${callers.join('\n')}`;
}

const CONSTANTS = `const floor = Math.floor;
const ceil = Math.ceil;
${Array.from({ length: CALLERS }, (_, index) => `const FACTOR${index} = ${index + 2};`).join('\n')}
`;

function lineCount(code: string): number {
    return code.split('\n').length - 1;
}

/**
 * A TypeScript module of about `lines` lines, with `marked` functions that
 * `mark` marks, each with its callers, among functions that it doesn't
 * mark. With none, the module doesn't mention a mark.
 */
export function generateModule(
    lines: number,
    marked = 0,
    mark: Mark = 'inline'
): string {
    const parts = marked > 0 ? [CONSTANTS] : [];
    for (let index = 0; index < marked; index++) {
        parts.push(markedFunction(index, mark));
    }

    let length = parts.reduce((sum, part) => sum + lineCount(part) + 1, 0);
    for (let index = 0; length < lines; index++) {
        const plain = plainFunction(index);
        parts.push(plain);
        length += lineCount(plain) + 1;
    }
    return parts.join('\n');
}
