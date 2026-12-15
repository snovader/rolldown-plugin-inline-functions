import { parseSync, type ESTree } from 'rolldown/utils';
import {
    moduleBindings,
    scopes,
    type Bindings,
    type Declaration,
    type Scope
} from './declarations.ts';
import { InlineError } from './errors.ts';
import { assemble, type Edit, type SourceMap } from './source-map.ts';
import { template, type Context, type Inlined } from './specialization.ts';
import { roleOf, walkOwn, walkValues, type Node } from './syntax.ts';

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

/** What the expansions of one module share */
interface Module {
    code: string;
    edits: Edit[];
    /** The functions that `@inline` marks */
    marked: Set<ESTree.Function>;
    bindings: Bindings;
    checkInitialized: boolean;
    checkReceiver: boolean;
}

/**
 * Expand the `@inline` functions of one module into their callers, and remove
 * them. Throws an `InlineError` for a use that it can't expand safely.
 */
export function inline(
    code: string,
    id: string,
    { checkInitialized = true, checkReceiver = true }: InlineOptions = {}
): Transformed {
    // The transform hook's AST lacks the comments that mark the functions.
    const { program, comments, errors } = parseSync(id, code);
    if (errors.length > 0) {
        throw new InlineError(errors[0].message, errors[0].labels.at(0)?.start);
    }

    const markers = new Map<number, number>();
    for (const comment of comments) {
        if (comment.value.trim() === '@inline') {
            const start = comment.end + code.slice(comment.end).search(/\S/);
            markers.set(start, comment.start);
        }
    }

    const all = scopes(program);
    const module: Module = {
        code,
        edits: [],
        marked: new Set(),
        bindings: moduleBindings(program),
        checkInitialized,
        checkReceiver
    };
    const inlined: Array<[Scope, Declaration, number]> = [];
    for (const scope of all) {
        for (const declaration of scope.declarations) {
            const marker = markers.get(declaration.start);
            if (marker != null && declaration.name != null) {
                markers.delete(declaration.start);
                module.marked.add(declaration.fn);
                inlined.push([scope, declaration, marker]);
            }
        }
    }
    for (const marker of markers.values()) {
        throw new InlineError(
            'Expected a local function or private instance method after @inline',
            marker
        );
    }

    const references = new Map<Scope, References>();
    const branded = new Set<Scope>();
    for (const [scope, declaration, marker] of inlined) {
        let found = references.get(scope);
        if (found == null) {
            found = referencesIn(scope);
            references.set(scope, found);
        }

        const { calls, readsBrand } = expand(module, scope, declaration, found);
        checkReferences(declaration, found, calls);

        // The copies of a class's methods share one brand, which the first
        // method that has a copy that reads it leaves in its place
        const declaresBrand = readsBrand && !branded.has(scope);
        if (declaresBrand) {
            branded.add(scope);
        }
        module.edits.push(
            removal(
                marker,
                declaration,
                declaresBrand ? found.brand : undefined
            )
        );
    }
    return assemble(code, id, module.edits);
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

/** What the expansion of one function did */
interface Expansion {
    /** The callees of the calls that it expanded */
    calls: Set<Node>;
    /** Whether a copy reads the class's brand */
    readsBrand: boolean;
}

/** Replace the body of each caller of `declaration` with a copy of its body. */
function expand(
    module: Module,
    scope: Scope,
    declaration: Declaration,
    { brand }: References
): Expansion {
    const { fn } = declaration;
    const name = declaration.name!;
    if (fn.async || fn.generator || fn.body == null) {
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

    const context: Context = {
        bindings: module.bindings,
        checkInitialized: module.checkInitialized,
        receiver:
            module.checkReceiver && brand != null
                ? { brand, checks: scope.receiverChecks! }
                : undefined
    };
    const expandInto = template(module.code, inlined, context);

    const calls = new Set<Node>();
    let readsBrand = false;
    for (const { fn: caller, className } of scope.callers) {
        const body = caller.body;
        if (caller === fn || body == null || body.body.length !== 1) {
            continue;
        }

        const statement = body.body[0];
        const call =
            statement.type === 'ReturnStatement'
                ? statement.argument
                : statement.type === 'ExpressionStatement'
                  ? statement.expression
                  : null;
        const callee =
            call?.type === 'CallExpression' ? calleeOf(call.callee) : null;
        if (call?.type !== 'CallExpression' || callee?.name !== name) {
            continue;
        }

        if (module.marked.has(caller)) {
            throw new InlineError(
                `An @inline function cannot forward to ${name}, which is @inline too`,
                call.start
            );
        }
        if (statement.type === 'ExpressionStatement' && returnsValue(fn.body)) {
            throw new InlineError(
                `Expected a return of ${name}(), which returns a value`,
                statement.start
            );
        }

        const { pieces, branded } = expandInto(caller, call, className);
        readsBrand ||= branded;
        calls.add(callee.node);
        module.edits.push({ start: body.start, end: body.end, pieces });
    }

    return { calls, readsBrand };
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

/** A reference to a function by its name, and the node that holds it */
interface Reference {
    node: Node;
    parent: Node | null;
}

/** What one walk of a scope finds for all of its `@inline` functions */
interface References {
    /** The references to each function that the scope declares with a name */
    byName: Map<string, Reference[]>;
    /** Where the scope first uses `eval`, which could name any of them */
    evalAt?: number;
    /**
     * For a class, the name of a private method that it doesn't have. A copy
     * reads it from `this`, as a call of a private method reads the method.
     */
    brand?: string;
}

/**
 * Finds the references to a scope's named functions in one walk of the scope,
 * rather than in one for each `@inline` function. A property or a label of
 * the same name refers to nothing, and is left out.
 */
function referencesIn(scope: Scope): References {
    const byName = new Map<string, Reference[]>();
    const references: References = { byName };
    const privateNames =
        scope.root.type === 'ClassBody' ? new Set<string>() : undefined;
    for (const { name } of scope.declarations) {
        if (name != null) {
            byName.set(name, []);
        }
    }

    walkValues(scope.root, (node, parent, key, grandparent) => {
        if (node.type === 'PrivateIdentifier') {
            privateNames?.add(node.name);
            byName.get('#' + node.name)?.push({ node, parent });
        } else if (
            node.type === 'Identifier' ||
            node.type === 'JSXIdentifier'
        ) {
            if (roleOf(parent, key, grandparent) === 'name') {
                return;
            }
            if (node.name === 'eval') {
                references.evalAt ??= node.start;
            }
            byName.get(node.name)?.push({ node, parent });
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
 * ordinary one could resolve to a global. A declaration of the same name
 * elsewhere counts too, since the plugin doesn't resolve which a call means.
 */
function checkReferences(
    { fn, name }: Declaration,
    { byName, evalAt }: References,
    calls: Set<Node>
): void {
    if (evalAt != null) {
        throw new InlineError(
            `eval could refer to removed @inline function ${name}`,
            evalAt
        );
    }

    for (const { node, parent } of byName.get(name!) ?? []) {
        const declared =
            node === fn.id ||
            (parent?.type === 'MethodDefinition' && parent.value === fn);
        if (declared || calls.has(node)) {
            continue;
        }

        const inside = node.start >= fn.start && node.end <= fn.end;
        const callers = name!.startsWith('#')
            ? "one of its class's instance methods, accessors or constructor"
            : 'a function or method of its module';
        throw new InlineError(
            inside
                ? `@inline function ${name} cannot refer to itself`
                : `Unsupported reference to @inline function ${name}: it can only be called as the whole body of ${callers}`,
            node.start
        );
    }
}
