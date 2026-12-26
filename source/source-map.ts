import { InlineError } from './errors.ts';

/** A version 3 source map, from a module's transformed code to its source */
export interface SourceMap {
    version: 3;
    sources: string[];
    sourcesContent: string[];
    names: string[];
    mappings: string;
}

/** A run of the transformed code, and where in the source it's from */
export interface Piece {
    text: string;
    /** The offset in the source of what the text is, or stands in for */
    origin: number;
    /**
     * Whether the text is the source's own from `origin` on, so that each
     * position in it maps to the source's. Otherwise all of it maps to
     * `origin`.
     */
    verbatim: boolean;
}

/** A range of the source, and the pieces that replace it */
export interface Edit {
    start: number;
    end: number;
    pieces: Piece[];
}

/** The pieces of `code` with `edits`, which this sorts, applied */
function piecesOf(code: string, edits: Edit[]): Piece[] {
    const pieces: Piece[] = [];
    let position = 0;
    for (const edit of edits.sort((a, b) => a.start - b.start)) {
        if (edit.start < position) {
            throw new InlineError('Overlapping @inline expansions', edit.start);
        }

        pieces.push(verbatim(code, position, edit.start), ...edit.pieces);
        position = edit.end;
    }
    pieces.push(verbatim(code, position, code.length));
    return pieces;
}

/**
 * Applies `edits` to `code`, and maps each piece of the result to where it's
 * from, so that a function's copied body maps to the function, rather than to
 * the caller that it replaced.
 */
export function assemble(
    code: string,
    id: string,
    edits: Edit[]
): { code: string; map: SourceMap } {
    const mappings = new Mappings(code);
    let output = '';
    for (const piece of piecesOf(code, edits)) {
        mappings.add(piece);
        output += piece.text;
    }

    return {
        code: output,
        map: {
            version: 3,
            sources: [id],
            sourcesContent: [code],
            names: [],
            mappings: mappings.toString()
        }
    };
}

/**
 * Applies `edits` to `code` without a map, for a build that writes none: the
 * mappings take about as long as the rest of a chunk's edits together.
 */
export function assembleCode(code: string, edits: Edit[]): string {
    let output = '';
    for (const piece of piecesOf(code, edits)) {
        output += piece.text;
    }
    return output;
}

/** The piece of `code` from `start` to `end`, as it is */
export function verbatim(code: string, start: number, end: number): Piece {
    return { text: code.slice(start, end), origin: start, verbatim: true };
}

const WORD = /[\w$]/;
const SPACE = /\s/;

/** The kind of run that a character is in: a mapping starts with each run */
function kindOf(character: string): number {
    if (WORD.test(character)) {
        return 1;
    }
    return SPACE.test(character) ? 0 : 2;
}

/** A source map's `mappings`, built a piece of the generated code at a time */
class Mappings {
    readonly #lineStarts: number[] = [0];
    /** The generated lines' segments, each as its fields' encoded deltas */
    readonly #lines: string[][] = [[]];
    #column = 0;
    #previousColumn = 0;
    #previousSourceLine = 0;
    #previousSourceColumn = 0;

    constructor(source: string) {
        for (let index = source.indexOf('\n'); index >= 0;) {
            this.#lineStarts.push(index + 1);
            index = source.indexOf('\n', index + 1);
        }
    }

    add({ text, origin, verbatim: copied }: Piece): void {
        // A piece that isn't the source's own maps from its start alone
        if (!copied && text !== '') {
            this.#segment(origin);
        }

        let kind = -1;
        for (let index = 0; index < text.length; index++) {
            const character = text[index];
            const next = kindOf(character);
            if (copied && next !== kind && next !== 0) {
                this.#segment(origin + index);
            }
            kind = next;

            if (character === '\n') {
                this.#lines.push([]);
                this.#column = 0;
                this.#previousColumn = 0;
            } else {
                this.#column++;
            }
        }
    }

    #segment(offset: number): void {
        const line = this.#lineOf(offset);
        const column = offset - this.#lineStarts[line];

        this.#lines[this.#lines.length - 1].push(
            encode(this.#column - this.#previousColumn) +
                encode(0) +
                encode(line - this.#previousSourceLine) +
                encode(column - this.#previousSourceColumn)
        );
        this.#previousColumn = this.#column;
        this.#previousSourceLine = line;
        this.#previousSourceColumn = column;
    }

    /** The index of the source's line that holds `offset`, by binary search */
    #lineOf(offset: number): number {
        let low = 0;
        let high = this.#lineStarts.length - 1;
        while (low < high) {
            const middle = (low + high + 1) >> 1;
            if (this.#lineStarts[middle] <= offset) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        return low;
    }

    toString(): string {
        return this.#lines.map(segments => segments.join(',')).join(';');
    }
}

const BASE64 =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** A number as a base64 VLQ, with its sign in the lowest bit */
function encode(value: number): string {
    let rest = value < 0 ? (-value << 1) | 1 : value << 1;
    let encoded = '';
    do {
        const digit = rest & 31;
        rest >>>= 5;
        encoded += BASE64[rest > 0 ? digit | 32 : digit];
    } while (rest > 0);
    return encoded;
}
