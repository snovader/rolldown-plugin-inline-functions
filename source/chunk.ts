import type { ESTree } from 'rolldown/utils';
import {
    moduleBindings,
    scopes,
    type Declaration,
    type Scope
} from './declarations.ts';
import { InlineError } from './errors.ts';
import {
    expandMarked,
    linesOf,
    parse,
    referencesIn,
    type Marked,
    type Module,
    type Reference
} from './inline.ts';
import { carrierIn, type Carrier } from './marks.ts';
import {
    assemble,
    assembleCode,
    type Edit,
    type SourceMap
} from './source-map.ts';
import { walk } from './syntax.ts';

/** How `inlineChunk()` applies the marks that a chunk's functions carry */
export interface ChunkOptions {
    /**
     * Whether the chunk is an ES module, whose functions are declared at its
     * top level and are strict, as an exported `@inline` function needs
     */
    esm: boolean;
    /**
     * Whether a copy reads each argument that might be uninitialized into a
     * constant at the call, as the call read it. Defaults to true.
     */
    checkInitialized?: boolean;
    /** Whether to map the result to the chunk. Defaults to true. */
    sourcemap?: boolean;
}

/** A chunk's transformed code, with what the plugin has to warn of */
export interface TransformedChunk {
    code: string;
    /** The map from the code to the chunk, if `sourcemap` asked for one */
    map?: SourceMap;
    /**
     * The `@noinline` functions that the chunk never calls by their names,
     * and so has no call to annotate of
     */
    uncalled: string[];
}

/** A function of a chunk with a carrier in its body */
interface Carried extends Carrier {
    fn: ESTree.Function;
    name: string;
}

/** How much of the code before a call says what the call follows */
const NEARBY = 64;

/** The comment that keeps a minifier from inlining the call after it */
const NOINLINE = '/* @__NOINLINE__ */ ';

/**
 * What's before a statement that follows another on its line. SWC takes a
 * comment there for the earlier statement's, and ignores it. Rolldown writes
 * each statement on a line of its own, where the comment is the call's.
 */
const FOLLOWS_STATEMENT = /[;}][^\S\n]*$/;

/** A call that already has the comment, as its source had, which Rolldown kept */
const ANNOTATED = /\/\*\s*[@#]__NOINLINE__\s*\*\/\s*$/;

/**
 * Apply the marks that `inline()` left on a chunk's functions, where Rolldown
 * has given each function one name, whichever way a module imported it.
 * Writes `@__NOINLINE__` before each call of a `@noinline` function, expands
 * each exported `@inline` function into its callers, and removes the carriers.
 * Returns undefined for a chunk without one. Throws an `InlineError` for a use
 * that it can't expand safely.
 */
export function inlineChunk(
    code: string,
    fileName: string,
    { esm, checkInitialized = true, sourcemap = true }: ChunkOptions
): TransformedChunk | undefined {
    const { program } = parse(fileName, code, esm ? 'module' : 'script');
    const carried = carriedIn(program);
    if (carried.length === 0) {
        return undefined;
    }

    const [top] = scopes(program, true);
    // Only a copy asks what an argument's name can hold
    const expands = carried.some(({ mark }) => mark === 'inline');
    const module: Module = {
        code,
        edits: [],
        marked: new Set(),
        bindings: expands
            ? moduleBindings(program, true)
            : { reassignable: new Set(), eager: new Set() },
        checkInitialized,
        // A private method is expanded in its module
        checkReceiver: false,
        chunk: true,
        bodyEdits: new Map(),
        carriers: new Map()
    };

    const inlined: Marked[] = [];
    const kept: Carried[] = [];
    const declared = expands
        ? declarationsOf(top)
        : new Map<ESTree.Function, Declaration>();
    for (const carrier of carried) {
        if (carrier.mark === 'noinline') {
            kept.push(carrier);
            module.carriers.set(carrier.fn, { edit: removalOf(code, carrier) });
            continue;
        }

        inlined.push(markedIn(top, declared.get(carrier.fn), carrier, esm));
        module.marked.add(carrier.fn);
        module.bodyEdits.set(carrier.fn, [removalOf(code, carrier)]);
    }

    // The references to the marked functions alone, of all that a chunk
    // declares
    const references = referencesIn(
        { ...top, declarations: inlined.map(({ declaration }) => declaration) },
        kept.map(({ name }) => name)
    );

    // Before the copies, each of which takes the comments of its body's calls
    const uncalled: string[] = [];
    for (const { name } of kept) {
        const calls = annotate(module, references.byName.get(name) ?? []);
        if (calls === 0) {
            uncalled.push(name);
        }
    }
    expandMarked(module, inlined, new Map([[top, references]]));

    if (!sourcemap) {
        return { code: assembleCode(code, module.edits), uncalled };
    }
    return { ...assemble(code, fileName, module.edits), uncalled };
}

/**
 * The functions of a chunk that carry a mark, in one walk. A function that's
 * no longer a declaration has no name of its own to find its calls by.
 */
function carriedIn(program: ESTree.Program): Carried[] {
    const carried: Carried[] = [];
    walk(program, node => {
        if (
            node.type !== 'FunctionDeclaration' &&
            node.type !== 'FunctionExpression' &&
            node.type !== 'ArrowFunctionExpression'
        ) {
            return;
        }
        if (node.body?.type !== 'BlockStatement') {
            return;
        }

        const carrier = carrierIn(node.body);
        if (carrier == null) {
            return;
        }
        if (node.type !== 'FunctionDeclaration' || node.id == null) {
            throw new InlineError(
                `Expected a function declaration for a function marked @${carrier.mark}, which the chunk has as an expression`,
                node.start
            );
        }
        carried.push({ ...carrier, fn: node, name: node.id.name });
    });
    return carried;
}

/** The declarations of a chunk's top level, by their functions */
function declarationsOf(top: Scope): Map<ESTree.Function, Declaration> {
    return new Map(
        top.declarations.map(declaration => [declaration.fn, declaration])
    );
}

/** The edit that removes a carrier, with its line */
function removalOf(code: string, { directive }: Carrier): Edit {
    return { ...linesOf(code, directive.start, directive.end), pieces: [] };
}

/**
 * An exported `@inline` function as one of the chunk's own functions, which
 * its callers are among. In another format a function is inside a wrapper, or
 * isn't strict, as a class's methods are.
 */
function markedIn(
    top: Scope,
    declaration: Declaration | undefined,
    { fn, name }: Carried,
    esm: boolean
): Marked {
    if (!esm || declaration == null) {
        throw new InlineError(
            `Exported @inline function ${name} can only be inlined at the top level of a chunk of format "es"`,
            fn.start
        );
    }
    if (declaration.name == null) {
        throw new InlineError(
            `Unsupported reference to @inline function ${name}: its chunk exports it, and it can only be inlined into callers in its own chunk`,
            fn.start
        );
    }
    return { scope: top, declaration, start: declaration.start };
}

/**
 * Writes the comment before each call of a function by its name, and returns
 * how many it has. A call in the body of an `@inline` function gets it in each
 * copy. The plugin doesn't resolve scopes: a call of a local of the same name
 * gets the comment too, which changes nothing but what a minifier may inline.
 */
function annotate(module: Module, references: Reference[]): number {
    let calls = 0;
    for (const { parent, key, grandparent } of references) {
        if (parent?.type !== 'CallExpression' || key !== 'callee') {
            continue;
        }

        calls++;
        // Only what's near the call, so that a chunk's calls don't each cost
        // a copy of the chunk
        const before = module.code.slice(
            Math.max(0, parent.start - NEARBY),
            parent.start
        );
        if (ANNOTATED.test(before)) {
            continue;
        }
        const statement = grandparent?.type === 'ExpressionStatement';
        editsAt(module, parent).push(
            ...annotation(parent, statement && FOLLOWS_STATEMENT.test(before))
        );
    }
    return calls;
}

/**
 * The comment before a call, which is `parenthesized` where the comment would
 * otherwise belong to what's before it.
 */
function annotation(
    call: ESTree.CallExpression,
    parenthesized: boolean
): Edit[] {
    const before: Edit = {
        start: call.start,
        end: call.start,
        pieces: [
            {
                text: parenthesized ? '(' + NOINLINE : NOINLINE,
                origin: call.start,
                verbatim: false
            }
        ]
    };
    if (!parenthesized) {
        return [before];
    }

    const after: Edit = {
        start: call.end,
        end: call.end,
        pieces: [{ text: ')', origin: call.end, verbatim: false }]
    };
    return [before, after];
}

/** The edits that one at `node` belongs to: a copied body's, or the chunk's */
function editsAt(module: Module, node: ESTree.Node): Edit[] {
    for (const [fn, edits] of module.bodyEdits) {
        if (node.start >= fn.start && node.end <= fn.end) {
            return edits;
        }
    }
    return module.edits;
}
