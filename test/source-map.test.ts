import { SourceMap } from 'node:module';
import { expect, it } from 'hypotes';
import { inline } from '#source/inline';

const SOURCE = `const DOUBLE = 2;

/* @inline */
function scaled(value, factor) {
    const product = value * factor;
    return product;
}

export function doubled(value) {
    return scaled(value, DOUBLE);
}

export const after = '𝄞' + doubled(1);
`;

interface Position {
    line: number;
    column: number;
}

/** The zero-based line and column of the first `text` in `code` */
function positionOf(code: string, text: string): Position {
    const offset = code.indexOf(text);
    expect(offset).toBeGreaterThanOrEqual(0);

    const before = code.slice(0, offset).split('\n');
    return { line: before.length - 1, column: before[before.length - 1].length };
}

/** Where the transformed code's first `text` is from in the source */
function originOf(text: string, source = SOURCE): Position {
    const { code, map } = inline(source, 'scales.js');
    const { line, column } = positionOf(code, text);

    const entry = new SourceMap({ ...map, file: 'scales.js', sourceRoot: '' }).findEntry(
        line,
        column
    );
    expect(entry).toHaveProperty('originalSource', 'scales.js');
    return {
        line: (entry as { originalLine: number }).originalLine,
        column: (entry as { originalColumn: number }).originalColumn
    };
}

it('names the module as the source, with its content', () => {
    const { map } = inline(SOURCE, 'scales.js');

    expect(map.sources).toStrictEqual(['scales.js']);
    expect(map.sourcesContent).toStrictEqual([SOURCE]);
});

it("maps a copied body to the function's own lines, not to the caller's", () => {
    expect(originOf('const product')).toStrictEqual(positionOf(SOURCE, 'const product'));
    expect(originOf('return product')).toStrictEqual(positionOf(SOURCE, 'return product'));
    expect(originOf('value * DOUBLE')).toStrictEqual(positionOf(SOURCE, 'value * factor'));
});

it('maps what replaces a parameter to the parameter that it replaces', () => {
    expect(originOf('DOUBLE;')).toStrictEqual(positionOf(SOURCE, 'factor;'));
});

it('maps what the plugin leaves alone to itself, before and after its edits', () => {
    for (const text of [
        'DOUBLE = 2',
        'function doubled',
        'doubled(value)',
        "after = '𝄞'",
        'doubled(1)'
    ]) {
        expect(originOf(text)).toStrictEqual(positionOf(SOURCE, text));
    }
});

it('maps the private check and eager read to the call and its argument', () => {
    const source = `
class Reader {
    /* @inline */ #read(size) { return () => size; }
    read() { return this.#read(SIZE); }
}
const SIZE = 1;`;
    expect(originOf('this.#inlineBrand', source)).toStrictEqual(positionOf(source, 'this.#read'));
    expect(originOf('SIZE;', source)).toStrictEqual(positionOf(source, 'SIZE)'));
    expect(originOf('return ()', source)).toStrictEqual(positionOf(source, 'return ()'));
});
