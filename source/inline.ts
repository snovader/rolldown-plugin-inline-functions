import { parseSync, type ESTree } from 'rolldown/utils';
import {
    reassignableNames,
    scopes,
    type Declaration,
    type Scope
} from './declarations.ts';
import { InlineError } from './errors.ts';
import { assemble, type Edit, type SourceMap } from './source-map.ts';
import { template, type Inlined } from './specialization.ts';
import { roleOf, walkOwn, walkValues, type Node } from './syntax.ts';

/** A module's transformed code, and the map from it to the module's source */
export interface Transformed {
    code: string;
    map: SourceMap;
}

/** What the expansions of one module share */
interface Module {
    code: string;
    edits: Edit[];
    /** The functions that `@inline` marks */
    marked: Set<ESTree.Function>;
    reassignable: Set<string>;
}

/**
 * Expand the `@inline` functions of one module into their callers, and remove
 * them. Throws an `InlineError` for a use that it can't expand safely.
 */
export function inline(code: string, id: string): Transformed {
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
        reassignable: reassignableNames(program)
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
    for (const [scope, declaration, marker] of inlined) {
        let found = references.get(scope);
        if (found == null) {
            found = referencesIn(scope);
            references.set(scope, found);
        }

        const calls = expand(module, scope, declaration);
        checkReferences(declaration, found.get(declaration.name!) ?? [], calls);
        module.edits.push({ start: marker, end: declaration.end, pieces: [] });
    }
    return assemble(code, id, module.edits);
}

/**
 * Replace the body of each caller of `declaration` with a copy of its body.
 * Returns the callees of the calls that it expanded.
 */
function expand(
    module: Module,
    scope: Scope,
    declaration: Declaration
): Set<Node> {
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

    const expandInto = template(module.code, inlined, module.reassignable);
    const calls = new Set<Node>();
    for (const caller of scope.callers) {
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

        calls.add(callee.node);
        module.edits.push({
            start: body.start,
            end: body.end,
            pieces: expandInto(caller, call.arguments)
        });
    }

    return calls;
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
 * function, the caller's `this` and `new.target`. `eval` could read the
 * parameters that the copy no longer has.
 */
function checkBody({ name, body }: Inlined): void {
    walkValues(body, (node, parent, key, grandparent) => {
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
        if (!method && node.type === 'MetaProperty') {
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

/** The references to each function that a scope declares with a name, by the name */
type References = Map<string, Reference[]>;

/**
 * Finds the references to a scope's named functions in one walk of the scope,
 * rather than in one for each `@inline` function. A property or a label of
 * the same name refers to nothing, and is left out.
 */
function referencesIn(scope: Scope): References {
    const references: References = new Map();
    for (const { name } of scope.declarations) {
        if (name != null) {
            references.set(name, []);
        }
    }

    walkValues(scope.root, (node, parent, key, grandparent) => {
        if (node.type === 'PrivateIdentifier') {
            references.get('#' + node.name)?.push({ node, parent });
        } else if (node.type === 'Identifier') {
            const found = references.get(node.name);
            if (found != null && roleOf(parent, key, grandparent) !== 'name') {
                found.push({ node, parent });
            }
        }
    });
    return references;
}

/**
 * The declaration is removed, so each reference to it has to be a call that
 * was expanded. A private name that's left would no longer parse, and an
 * ordinary one could resolve to a global. A declaration of the same name
 * elsewhere counts too, since the plugin doesn't resolve which a call means.
 */
function checkReferences(
    { fn, name }: Declaration,
    references: Reference[],
    calls: Set<Node>
): void {
    for (const { node, parent } of references) {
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
