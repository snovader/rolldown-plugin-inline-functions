import type { ESTree, ParseResult } from 'rolldown/utils';
import { InlineError } from './errors.ts';
import type { Edit, Piece } from './source-map.ts';
import { afterDirectives } from './specialization.ts';

/**
 * What a comment asks for of the function after it: `@inline`, to copy it into
 * the functions that forward to it, or `@noinline`, to keep a minifier from
 * folding it into a caller.
 */
export type Mark = 'inline' | 'noinline';

/** A marker comment, and where it starts */
export interface Marker {
    mark: Mark;
    start: number;
    /**
     * Whether it's a doc comment, as `/** @inline *\/`. A documentation tool
     * can have a tag of the same name for a type, which is no mark.
     */
    doc: boolean;
}

/** The `*` that a doc comment starts with, and that starts each of its lines */
const DOC_MARGIN = /^\s*\*+/gm;

const MARKS: Record<string, Mark | undefined> = {
    '@inline': 'inline',
    '@noinline': 'noinline'
};

/**
 * A module's marker comments, each by the offset of what follows it. A comment
 * marks only what it says alone, as `/* @inline *\/` or `// @noinline`, or as
 * a doc comment, `/** @inline *\/`, whose lines can each start with `*`.
 */
export function markersOf(
    code: string,
    comments: ParseResult['comments']
): Map<number, Marker> {
    const markers = new Map<number, Marker>();
    const starts = new Set<number>();
    for (const comment of comments) {
        const doc = comment.type === 'Block' && comment.value.startsWith('*');
        const said = doc
            ? comment.value.replaceAll(DOC_MARGIN, '')
            : comment.value;
        const mark = MARKS[said.trim()];
        if (mark == null) {
            continue;
        }

        if (starts.has(comment.start)) {
            throw new InlineError(
                'A function cannot be both @inline and @noinline, or marked twice',
                comment.start
            );
        }
        const target = comment.end + code.slice(comment.end).search(/\S/);
        starts.add(target);
        markers.set(target, { mark, start: comment.start, doc });
    }
    return markers;
}

/**
 * What a carrier's directive starts with. `renderChunk` looks for it in a
 * chunk's code before it parses the chunk.
 */
export const CARRIER_PREFIX = 'inline-functions:';

/**
 * Rolldown drops a module's comments, and may rename a function in a chunk.
 * A directive in the function's body reaches the chunk with the function,
 * under whatever name it has there, and is dropped with a function that
 * nothing uses. It does nothing when it runs.
 */
function carrierOf(mark: Mark): string {
    return CARRIER_PREFIX + mark;
}

/** The edit that removes a function's marker comment, up to its declaration */
export function markerRemoval(marker: Marker, declarationStart: number): Edit {
    return { start: marker.start, end: declarationStart, pieces: [] };
}

/**
 * The carrier of `mark` as a statement, which goes after a body's own
 * directives, since those have to stay first
 */
export function carrierPiece(mark: Mark, origin: number): Piece {
    return { text: ` "${carrierOf(mark)}";`, origin, verbatim: false };
}

/** The edit that puts the carrier of `mark` in a function's body */
export function carrierInsertion(
    code: string,
    mark: Mark,
    body: ESTree.FunctionBody
): Edit {
    const position = afterDirectives(body);
    const piece = carrierPiece(mark, body.start);
    // A directive without its semicolon would continue into the carrier
    if (position > body.start + 1 && code[position - 1] !== ';') {
        piece.text = ';' + piece.text;
    }
    return { start: position, end: position, pieces: [piece] };
}

/** A carrier in a chunk's function: its mark, and the directive to remove */
export interface Carrier {
    mark: Mark;
    directive: ESTree.Span;
}

/** The carrier among the directives of a function's body, if it has one */
export function carrierIn(body: ESTree.FunctionBody): Carrier | undefined {
    for (const statement of body.body) {
        if (
            statement.type !== 'ExpressionStatement' ||
            statement.directive == null
        ) {
            break;
        }

        if (statement.directive === carrierOf('inline')) {
            return { mark: 'inline', directive: statement };
        }
        if (statement.directive === carrierOf('noinline')) {
            return { mark: 'noinline', directive: statement };
        }
    }
    return undefined;
}
