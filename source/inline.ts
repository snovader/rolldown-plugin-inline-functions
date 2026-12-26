import { parseSync, type ESTree, type ParseResult } from 'rolldown/utils';
import {
    addBoundNames,
    moduleBindings,
    scopes,
    type Bindings,
    type Caller,
    type Declaration,
    type Scope
} from './declarations.ts';
import { InlineError } from './errors.ts';
import {
    carrierIn,
    carrierInsertion,
    carrierPiece,
    markerRemoval,
    markersOf,
    type Mark,
    type Marker
} from './marks.ts';
import { shadowedRanges } from './shadows.ts';
import { assemble, type Edit, type SourceMap } from './source-map.ts';
import { template, type Context, type Inlined } from './specialization.ts';
import {
    isType,
    roleOf,
    walk,
    walkOwn,
    walkValues,
    type Node
} from './syntax.ts';

/** A module's transformed code, and the map from it to the module's source */
export interface Transformed {
    code: string;
    map: SourceMap;
}

/** How `inline()` expands a module's functions */
export interface InlineOptions {
    /**
     * Whether a copy reads each argument that might be uninitialized into a
     * constant at the call, as the call read it. Defaults to true.
     */
    checkInitialized?: boolean;
    /**
     * Whether a copy of a private method checks, as a call did, that its
     * receiver is an instance of the class. Defaults to true.
     */
    checkReceiver?: boolean;
}

/** What the expansions of one module, or of one chunk, share */
export interface Module {
    code: string;
    edits: Edit[];
    /** The functions that `@inline` marks */
    marked: Set<ESTree.Function>;
    bindings: Bindings;
    checkInitialized: boolean;
    checkReceiver: boolean;
    /**
     * Whether the code is a chunk that Rolldown wrote, rather than a module's
     * source: a caller may then pass a literal, and nothing has to stay where
     * a function was.
     */
    chunk: boolean;
    /** For a function of a chunk, the edits that each copy of its body gets */
    bodyEdits: Map<ESTree.Function, Edit[]>;
    /**
     * For each function that a mark is carried in, the edit of its body that
     * puts the carrier there, or in a chunk, takes it out. A copy replaces a
     * caller's whole body, so `expand()` takes the caller's entry, and
     * `expandMarked()` applies the edits that are left.
     */
    carriers: Map<ESTree.Function, CarrierEdit>;
}

/** The edit of a function's body for its carrier */
export interface CarrierEdit {
    edit: Edit;
    /**
     * In a module, the mark that a copy carries where it replaces the body.
     * A chunk's copy carries none: the marks are applied there.
     */
    copied?: Mark;
}

/** A function that `@inline` marks, to expand and remove */
export interface Marked {
    scope: Scope;
    declaration: Declaration;
    /** Where what's removed starts: the marker's comment, or the declaration */
    start: number;
}

/** A module's or a chunk's syntax tree, with its comments */
export function parse(
    id: string,
    code: string,
    sourceType?: 'module' | 'script'
): Pick<ParseResult, 'program' | 'comments'> {
    const options = sourceType ? ({ lang: 'js', sourceType } as const) : null;
    const { program, comments, errors } = parseSync(id, code, options);
    if (errors.length > 0) {
        throw new InlineError(errors[0].message, errors[0].labels.at(0)?.start);
    }
    return { program, comments };
}

/**
 * Expand the `@inline` functions of one module into their callers, and remove
 * them. A function that the module exports can have callers in other modules,
 * and a `@noinline` function's calls get their comment in the chunk: either
 * gets a directive that carries its mark there, for `inlineChunk()`. Throws
 * an `InlineError` for a use that it can't expand safely.
 */
export function inline(
    code: string,
    id: string,
    { checkInitialized = true, checkReceiver = true }: InlineOptions = {}
): Transformed {
    // The transform hook's AST lacks the comments that mark the functions.
    const { program, comments } = parse(id, code);
    const markers = markersOf(code, comments);

    const all = scopes(program);
    const module: Module = {
        code,
        edits: [],
        marked: new Set(),
        bindings: moduleBindings(program),
        checkInitialized,
        checkReceiver,
        chunk: false,
        bodyEdits: new Map(),
        carriers: new Map()
    };
    const inlined: Marked[] = [];
    for (const scope of all) {
        for (const declaration of scope.declarations) {
            const marker = markers.get(declaration.start);
            if (marker == null) {
                continue;
            }

            // A function that the module exports has no name to be called by
            // here, and a default export may have none at all
            const { fn, name } = declaration;
            const known = name ?? declaration.exported;
            if (marker.mark === 'inline' && name != null) {
                module.marked.add(fn);
                inlined.push({ scope, declaration, start: marker.start });
            } else if (scope === all[0] && known != null) {
                carry(module, fn, known, marker, declaration.start);
            } else {
                // A method that isn't private, or one with `@noinline`
                continue;
            }
            markers.delete(declaration.start);
        }
    }
    for (const [target, { mark, start, doc }] of markers) {
        const declared = declaredAt(program, target);
        // A documentation tool's tag for a type, of the same name as a mark
        if (doc && declared != null && isType(declared)) {
            continue;
        }
        // `declare function` has no implementation to mark instead
        if (declared?.type === 'TSDeclareFunction' && !declared.declare) {
            const name = declared.id?.name ?? 'the function';
            throw new InlineError(overloadMessage(mark, name), start);
        }
        throw new InlineError(
            mark === 'inline'
                ? 'Expected a function declared in the module or a private instance method after @inline'
                : 'Expected a function declared in the module after @noinline',
            start
        );
    }

    expandMarked(module, inlined, new Map());
    return assemble(code, id, module.edits);
}

/** What a mark before an overload signature gets, which has no body to apply it to */
function overloadMessage(mark: Mark, name: string): string {
    return `Expected @${mark} before the implementation of ${name}, after its overload signatures`;
}

/**
 * What the statement at `offset` declares, or the statement itself, where a
 * mark found no function: a type, or an overload signature, whose
 * implementation is the one after it. Walks the module, for an error alone.
 */
function declaredAt(program: ESTree.Program, offset: number): Node | undefined {
    let declared: Node | undefined;
    walk(program, node => {
        if (declared != null || node.start > offset || node.end <= offset) {
            return false;
        }
        if (node.start !== offset) {
            return;
        }

        const exports =
            node.type === 'ExportNamedDeclaration' ||
            node.type === 'ExportDefaultDeclaration';
        declared = (exports ? node.declaration : null) ?? node;
        return false;
    });
    return declared;
}

/**
 * Leaves the mark of a function, which is known as `name`, in its body for
 * the chunk, in place of its comment. The function is checked here, where an
 * error names the source, as far as the function alone can be.
 */
function carry(
    module: Module,
    fn: ESTree.Function,
    name: string,
    marker: Marker,
    declarationStart: number
): void {
    const { mark } = marker;
    let body: ESTree.FunctionBody;
    if (mark === 'inline') {
        body = inlinedOf(name, fn).body;
        // So that it can't forward to one that's inlined in the module
        module.marked.add(fn);
    } else {
        body = bodyOf(name, fn);
    }

    module.edits.push(markerRemoval(marker, declarationStart));
    module.carriers.set(fn, {
        edit: carrierInsertion(module.code, mark, body),
        copied: mark
    });
}

/**
 * Expands each marked function into its callers, checks that no other
 * reference to it is left, and removes it. `references` holds what's already
 * been found for a scope, and gets the rest. Then applies the carriers'
 * edits to the bodies that no copy replaced.
 */
export function expandMarked(
    module: Module,
    inlined: Marked[],
    references: Map<Scope, References>
): void {
    const branded = new Set<Scope>();
    const forwards = new Map<Scope, Forwards>();
    for (const { scope, declaration, start } of inlined) {
        let found = references.get(scope);
        if (found == null) {
            found = referencesIn(scope);
            references.set(scope, found);
        }
        let forwarding = forwards.get(scope);
        if (forwarding == null) {
            forwarding = forwardsIn(scope, module.chunk);
            forwards.set(scope, forwarding);
        }

        const brand = module.checkReceiver ? found.brand : undefined;
        const calls = expand(module, declaration, forwarding, brand);
        checkReferences(module, scope, declaration, found, calls);

        // The copies of a class's methods share one brand, which the first
        // marked method leaves in its place. A method without a copy leaves it
        // too, so that an instance still has a private member, and the class
        // can't construct one object twice, as a base constructor allows.
        const declaresBrand = brand != null && !branded.has(scope);
        if (declaresBrand) {
            branded.add(scope);
        }
        module.edits.push(
            module.chunk
                ? chunkRemoval(module.code, declaration)
                : removal(start, declaration, declaresBrand ? brand : undefined)
        );
    }

    for (const { edit } of module.carriers.values()) {
        module.edits.push(edit);
    }
}

/**
 * What replaces a removed declaration: an empty statement or class element,
 * so that the next statement or computed method can't continue an expression
 * or a field's initializer, and so that the directive prologue ends where it
 * did. With `brand`, the empty private method that the class's copies read.
 */
function removal(
    marker: number,
    declaration: Declaration,
    brand: string | undefined
): Edit {
    const text = brand ? `;${brand}() {}` : ';';
    return {
        start: marker,
        end: declaration.end,
        pieces: [{ text, origin: declaration.start, verbatim: false }]
    };
}

/**
 * In a chunk, Rolldown ends each statement with a semicolon or a brace, so
 * nothing can continue into what follows a removed function, and a module has
 * no directive but "use strict", which it doesn't need. The function's lines
 * go with it.
 */
function chunkRemoval(code: string, declaration: Declaration): Edit {
    return {
        ...linesOf(code, declaration.start, declaration.end),
        pieces: endsStatement(code, declaration.start)
            ? []
            : [{ text: ';', origin: declaration.start, verbatim: false }]
    };
}

const SPACE = /\s/;

/**
 * Whether the code before `offset` is empty or ends a statement. It looks
 * back from the offset, since a slice of all that's before it would cost each
 * removed function a pass over the chunk.
 */
function endsStatement(code: string, offset: number): boolean {
    let last = offset - 1;
    while (last >= 0 && SPACE.test(code[last])) {
        last--;
    }
    return last < 0 || code[last] === ';' || code[last] === '}';
}

/**
 * The range from `start` to `end`, with the lines that it's on if nothing
 * else is on them, so that removing it leaves no blank line
 */
export function linesOf(
    code: string,
    start: number,
    end: number
): { start: number; end: number } {
    const lineStart = code.lastIndexOf('\n', start - 1) + 1;
    const newline = code.indexOf('\n', end);
    const lineEnd = newline < 0 ? code.length : newline + 1;

    const alone =
        code.slice(lineStart, start).trim() === '' &&
        code.slice(end, lineEnd).trim() === '';
    return alone ? { start: lineStart, end: lineEnd } : { start, end };
}

/** The body of a function that has one, as a declaration in an overload hasn't */
function bodyOf(name: string, fn: ESTree.Function): ESTree.FunctionBody {
    if (fn.body == null) {
        throw new InlineError(`Expected a body for ${name}`, fn.start);
    }
    return fn.body;
}

/** A marked function as what its callers get a copy of, if it can be copied */
function inlinedOf(name: string, fn: ESTree.Function): Inlined {
    // A private method's overload signature is a method without a body
    if (fn.body == null) {
        throw new InlineError(overloadMessage('inline', name), fn.start);
    }
    if (fn.async || fn.generator) {
        throw new InlineError(
            `Expected a synchronous body for ${name}`,
            fn.start
        );
    }

    const params = fn.params.map(parameter => {
        if (parameter.type !== 'Identifier') {
            throw new InlineError(
                `Expected simple parameters in ${name}`,
                parameter.start
            );
        }
        return parameter.name;
    });
    const inlined: Inlined = { name, body: fn.body, params };
    checkBody(inlined);
    return inlined;
}

/** A caller whose whole body is one call of a function by its name */
interface Forward extends Caller {
    body: ESTree.FunctionBody;
    /** The statement that the call is: a return, or an expression */
    statement: ESTree.ReturnStatement | ESTree.ExpressionStatement;
    call: ESTree.CallExpression;
    callee: Node;
}

/** A scope's forwarding callers, by the name that each calls */
type Forwards = Map<string, Forward[]>;

/**
 * Finds the callers of a scope that forward, in one pass over them, rather
 * than in one for each `@inline` function: a chunk's callers are all of its
 * functions and methods.
 */
function forwardsIn(scope: Scope, chunk: boolean): Forwards {
    const forwards: Forwards = new Map();
    for (const caller of scope.callers) {
        const body = caller.fn.body;
        const statement = body == null ? undefined : onlyStatement(body, chunk);
        if (
            body == null ||
            (statement?.type !== 'ReturnStatement' &&
                statement?.type !== 'ExpressionStatement')
        ) {
            continue;
        }

        const call =
            statement.type === 'ReturnStatement'
                ? statement.argument
                : statement.expression;
        const callee =
            call?.type === 'CallExpression' ? calleeOf(call.callee) : undefined;
        if (call?.type !== 'CallExpression' || callee == null) {
            continue;
        }

        const forward = {
            ...caller,
            body,
            statement,
            call,
            callee: callee.node
        };
        const named = forwards.get(callee.name);
        if (named == null) {
            forwards.set(callee.name, [forward]);
        } else {
            named.push(forward);
        }
    }
    return forwards;
}

/**
 * Replace the body of each caller of `declaration`, of `forwards`, with a
 * copy of its body, which reads `brand` first if it's given. Returns the
 * callees of the calls that it expanded.
 */
function expand(
    module: Module,
    declaration: Declaration,
    forwards: Forwards,
    brand: string | undefined
): Set<Node> {
    const { fn } = declaration;
    const name = declaration.name!;
    const inlined = inlinedOf(name, fn);

    const context: Context = {
        bindings: module.bindings,
        checkInitialized: module.checkInitialized,
        brand,
        literals: module.chunk,
        bodyEdits: module.bodyEdits.get(fn)
    };
    const expandInto = template(module.code, inlined, context);

    const calls = new Set<Node>();
    for (const forward of forwards.get(name) ?? []) {
        const { fn: caller, className, body, statement, call } = forward;
        if (caller === fn) {
            continue;
        }
        // The code of another module, which calls a local of the same name
        if (module.chunk && declaresName(forward, name)) {
            continue;
        }

        if (module.marked.has(caller)) {
            throw new InlineError(
                `An @inline function cannot forward to ${name}, which is @inline too`,
                call.start
            );
        }
        if (
            statement.type === 'ExpressionStatement' &&
            returnsValue(inlined.body)
        ) {
            throw new InlineError(
                `Expected a return of ${name}(), which returns a value`,
                statement.start
            );
        }

        // The copy replaces the body that the caller's carrier is in, or
        // would be put in
        const carrier = module.carriers.get(caller);
        module.carriers.delete(caller);
        const leading = carrier?.copied
            ? [carrierPiece(carrier.copied, body.start)]
            : [];

        calls.add(forward.callee);
        module.edits.push({
            start: body.start,
            end: body.end,
            pieces: expandInto(caller, call, className, leading)
        });
    }

    return calls;
}

/**
 * Whether a caller's call by `name` is of its own parameter, or of its class:
 * the two that can have the name between a chunk's top level and a body that
 * is one call
 */
function declaresName({ fn, className }: Caller, name: string): boolean {
    if (className === name) {
        return true;
    }
    const bound = new Set<string>();
    for (const param of fn.params) {
        addBoundNames(param, bound);
    }
    return bound.has(name);
}

/**
 * The statement that a body consists of, if it's one. In a `chunk`, a marked
 * function's body has its carrier before it. Called for each caller of a
 * scope, so it copies nothing.
 */
function onlyStatement(
    body: ESTree.FunctionBody,
    chunk: boolean
): ESTree.FunctionBody['body'][number] | undefined {
    const statements = body.body;
    if (statements.length === 1) {
        return statements[0];
    }

    const carried =
        chunk &&
        statements.length === 2 &&
        carrierIn(body)?.directive === statements[0];
    return carried ? statements[1] : undefined;
}

/** The name that a call's callee refers to a function or private method by */
function calleeOf(callee: Node): { name: string; node: Node } | undefined {
    if (callee.type === 'Identifier') {
        return { name: callee.name, node: callee };
    }
    if (
        callee.type === 'MemberExpression' &&
        callee.object.type === 'ThisExpression' &&
        callee.property.type === 'PrivateIdentifier'
    ) {
        return { name: '#' + callee.property.name, node: callee.property };
    }
    return undefined;
}

/**
 * A copied body runs in its caller, with the caller's `arguments`, and for a
 * function, its `this`. Even a private method can acquire a different
 * `new.target` in a constructor, while `import.meta` is the module's wherever
 * it's read. Each copy of a tagged template would supply the tag with a
 * different template object.
 *
 * The scope's check for `eval`, of `checkReferences()`, covers a body too.
 * The check here comes first, to say that it's the function's own use. A
 * `with` statement, in a script, could take a name that replaces a parameter
 * for a property of its object.
 */
function checkBody({ name, body }: Inlined): void {
    walkValues(body, (node, parent, key, grandparent) => {
        if (node.type === 'WithStatement') {
            throw new InlineError(
                `@inline function ${name} cannot use with`,
                node.start
            );
        }
        if (node.type === 'TaggedTemplateExpression') {
            throw new InlineError(
                `@inline function ${name} cannot copy a tagged template`,
                node.start
            );
        }
        if (
            node.type === 'Identifier' &&
            node.name === 'eval' &&
            roleOf(parent, key, grandparent) !== 'name'
        ) {
            throw new InlineError(
                `@inline function ${name} cannot use eval`,
                node.start
            );
        }
    });

    const method = name.startsWith('#');
    walkOwn(body, (node, parent, key, grandparent) => {
        if (
            node.type === 'Identifier' &&
            node.name === 'arguments' &&
            roleOf(parent, key, grandparent) !== 'name'
        ) {
            throw new InlineError(
                `@inline function ${name} cannot use arguments`,
                node.start
            );
        }
        // A private method's callers are methods of the same instance
        if (!method && node.type === 'ThisExpression') {
            throw new InlineError(
                `@inline function ${name} cannot use this`,
                node.start
            );
        }
        if (node.type === 'MetaProperty' && node.meta.name === 'new') {
            throw new InlineError(
                `@inline function ${name} cannot use new.target`,
                node.start
            );
        }
    });
}

/** Whether a body returns a value, which a caller that only calls it drops */
function returnsValue(body: ESTree.FunctionBody): boolean {
    let found = false;
    const visit = (node: Node): void => {
        found ||= node.type === 'ReturnStatement' && node.argument != null;
    };
    walkOwn(body, visit, false);
    return found;
}

/**
 * A reference to a function by its name, the node that holds it, in its
 * property `key`, and that node's own holder
 */
export interface Reference {
    node: Node;
    parent: Node | null;
    key: string;
    grandparent: Node | null;
}

/** What one walk of a scope finds for all of its `@inline` functions */
export interface References {
    /** The references to each function that the scope declares with a name */
    byName: Map<string, Reference[]>;
    /** Where the scope first uses `eval`, which could name any of them */
    evalAt?: number;
    /**
     * Where the scope first calls `eval` by its name. Only such a call runs
     * its code in the scope: `eval` under another name, or as a value, runs
     * it as a script, which can't name a module's function.
     */
    directEvalAt?: number;
    /**
     * For a chunk, where each name is declared again, once a reference asks:
     * see `shadowedRanges()`
     */
    shadows?: Map<string, ESTree.Span[]>;
    /**
     * For a class, the name of a private method that it doesn't have. A copy
     * reads it from `this`, as a call of a private method reads the method.
     */
    brand?: string;
}

/**
 * Finds the references to a scope's named functions in one walk of the scope,
 * rather than in one for each `@inline` function. A property or a label of
 * the same name refers to nothing, and is left out. With `names`, it finds
 * the references to those too, which a chunk's nested functions can have.
 */
export function referencesIn(
    scope: Scope,
    names: Iterable<string> = []
): References {
    const byName = new Map<string, Reference[]>();
    const references: References = { byName };
    const privateNames =
        scope.root.type === 'ClassBody' ? new Set<string>() : undefined;
    for (const { name } of scope.declarations) {
        if (name != null) {
            byName.set(name, []);
        }
    }
    for (const name of names) {
        byName.set(name, []);
    }

    walkValues(scope.root, (node, parent, key, grandparent) => {
        if (node.type === 'PrivateIdentifier') {
            privateNames?.add(node.name);
            byName
                .get('#' + node.name)
                ?.push({ node, parent, key, grandparent });
        } else if (
            node.type === 'Identifier' ||
            node.type === 'JSXIdentifier'
        ) {
            if (roleOf(parent, key, grandparent) === 'name') {
                return;
            }
            if (node.name === 'eval') {
                references.evalAt ??= node.start;
                if (parent?.type === 'CallExpression' && key === 'callee') {
                    references.directEvalAt ??= node.start;
                }
            }
            byName.get(node.name)?.push({ node, parent, key, grandparent });
        }
    });

    if (privateNames != null) {
        references.brand = unusedPrivateName(privateNames);
    }
    return references;
}

/**
 * Reading a private method checks the receiver, before the arguments run. A
 * field wouldn't do for the check: it could still be uninitialized during an
 * earlier field's initializer, while a class's methods are all there at once.
 */
function unusedPrivateName(taken: Set<string>): string {
    let name = 'inlineBrand';
    while (taken.has(name)) {
        name += '$';
    }
    return '#' + name;
}

/**
 * The declaration is removed, so each reference to it has to be a call that
 * was expanded. A private name that's left would no longer parse, and an
 * ordinary one could resolve to a global.
 *
 * In a module, a declaration of the same name elsewhere counts too, since the
 * plugin doesn't resolve which a call means, and any use of `eval`. A chunk
 * holds other modules, and the code of packages, which its user can't change:
 * there, a name within the reach of a local of the same name means the local,
 * and only a call of `eval` by its name can read the chunk's function.
 */
function checkReferences(
    { chunk }: Module,
    scope: Scope,
    { fn, name }: Declaration,
    found: References,
    calls: Set<Node>
): void {
    const evalAt = chunk ? found.directEvalAt : found.evalAt;
    if (evalAt != null) {
        throw new InlineError(
            `eval could refer to removed @inline function ${name}`,
            evalAt
        );
    }

    const { byName } = found;
    for (const { node, parent } of byName.get(name!) ?? []) {
        const declared =
            node === fn.id ||
            (parent?.type === 'MethodDefinition' && parent.value === fn);
        if (declared) {
            continue;
        }

        if (chunk) {
            // Found only for a reference that needs it: most chunks have none
            found.shadows ??= shadowedRanges(
                scope.root,
                new Set(byName.keys())
            );
            if (isWithin(node, found.shadows.get(name!))) {
                continue;
            }
        }
        if (calls.has(node)) {
            continue;
        }

        // What another chunk imports, or the bundle's users do
        const exportedByChunk =
            chunk &&
            (parent?.type === 'ExportSpecifier' ||
                parent?.type === 'ExportDefaultDeclaration');
        if (exportedByChunk) {
            throw new InlineError(
                `Unsupported reference to @inline function ${name}: its chunk exports it, and it can only be inlined into callers in its own chunk`,
                node.start
            );
        }

        const inside = node.start >= fn.start && node.end <= fn.end;
        const callers = name!.startsWith('#')
            ? "one of its class's instance methods, accessors or constructor"
            : `a function or method of its ${chunk ? 'chunk' : 'module'}`;
        throw new InlineError(
            inside
                ? `@inline function ${name} cannot refer to itself`
                : `Unsupported reference to @inline function ${name}: it can only be called as the whole body of ${callers}`,
            node.start
        );
    }
}

function isWithin(node: Node, ranges: ESTree.Span[] | undefined): boolean {
    return (
        ranges?.some(
            ({ start, end }) => node.start >= start && node.end <= end
        ) ?? false
    );
}
