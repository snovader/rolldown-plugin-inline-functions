import type { ESTree } from 'rolldown/utils';
import type { Bindings } from './declarations.ts';
import { InlineError } from './errors.ts';
import { verbatim, type Piece } from './source-map.ts';
import { roleOf, walkValues, type Node, type Role } from './syntax.ts';

/** The function that a caller's body becomes a copy of */
export interface Inlined {
    name: string;
    body: ESTree.FunctionBody;
    params: string[];
}

/** What the copies of a function depend on, beyond its body */
export interface Context {
    bindings: Bindings;
    /**
     * Whether a copy reads each argument that might be uninitialized into a
     * constant at the call, as the call read it
     */
    checkInitialized: boolean;
    /**
     * For a private method, the empty private method that a copy reads from
     * `this` first, to check the receiver as the call did
     */
    brand?: string;
}

/** The pieces of the body's copy for the forwarding `call` in `fn` */
export type Expand = (
    fn: ESTree.Function,
    call: ESTree.CallExpression,
    className?: string
) => Piece[];

/** A use of one of the function's parameters in its body */
interface Use {
    node: Node;
    /** The parameter's index */
    index: number;
    role: Role;
    /** The call's callee that the use names the method of, as `view[use]()` */
    method?: ESTree.MemberExpression;
}

/**
 * Locate the parameters' uses once. A caller forwards its own parameters
 * under the same names, so only the uses of the others are replaced, each
 * with the identifier or the method name that the caller passes. A use can be
 * replaced where it only reads the parameter: not where it's assigned to or
 * declared again, nor where the plugin doesn't know what it is.
 */
export function template(
    code: string,
    { name, body, params }: Inlined,
    { bindings, checkInitialized, brand }: Context
): Expand {
    const identifiers = new Set<string>();
    const uses: Use[] = [];
    walkValues(body, (node, parent, key, grandparent) => {
        if (node.type !== 'Identifier' && node.type !== 'JSXIdentifier') {
            return;
        }
        const role = roleOf(parent, key, grandparent);
        if (role === 'name') {
            return;
        }

        identifiers.add(node.name);
        const index = params.indexOf(node.name);
        if (index >= 0) {
            const method = calledMethod(node, parent, grandparent);
            uses.push({ node, index, role, method });
        }
    });

    // Replacing no use would drop the caller's only reference to the name,
    // and TypeScript drops an import that nothing refers to, with the side
    // effects of the module that it imports.
    const used = new Set(uses.map(use => use.index));
    const captures = (arg: ESTree.Argument, index: number): boolean =>
        arg.type === 'Identifier' &&
        bindings.eager.has(arg.name) &&
        (checkInitialized || !used.has(index));

    return (fn, call, className) => {
        if (className && identifiers.has(className)) {
            throw new InlineError(
                `@inline function ${name} could capture class name ${className}`,
                fn.start
            );
        }

        const args = call.arguments;
        const captured = args.map(
            (arg, index) => index >= fn.params.length && captures(arg, index)
        );
        const names = argumentNames(fn, params, args, identifiers, {
            reassignable: bindings.reassignable,
            captured
        });
        const constants = argumentConstants(call, params, captured);
        const statements = brand
            ? [brandRead(call, brand), ...constants]
            : constants;

        const pieces: Piece[] = [];
        let position = body.start;
        if (statements.length > 0) {
            position = afterDirectives(body);
            // A directive without its semicolon would continue into them
            if (position > body.start + 1 && code[position - 1] !== ';') {
                statements[0].text = ';' + statements[0].text;
            }
            pieces.push(verbatim(code, body.start, position), ...statements);
        }

        for (const { node, index, role, method } of uses) {
            if (index < fn.params.length) {
                continue;
            }

            let start = node.start;
            let end = node.end;
            let text = names[index];
            if (method != null && args[index].type === 'Literal') {
                // Keep the receiver so the call still binds the same `this`.
                start = method.object.end;
                end = method.end;
                text = methodAccess(method, text);
            } else if (role !== 'read' || args[index].type !== 'Identifier') {
                throw new InlineError(
                    `Unsupported use of @inline parameter ${params[index]}`,
                    node.start
                );
            }

            pieces.push(verbatim(code, position, start), {
                text,
                origin: node.start,
                verbatim: false
            });
            position = end;
        }
        pieces.push(verbatim(code, position, body.end));
        return pieces;
    };
}

/**
 * A call of a private method reads the method from `this` before its
 * arguments, which throws a `TypeError` for a receiver that isn't an instance.
 * A copy reads the brand instead.
 */
function brandRead(call: ESTree.CallExpression, brand: string): Piece {
    return { text: ` this.${brand};`, origin: call.start, verbatim: false };
}

/**
 * The statements that read each `captured` argument into a constant named as
 * the parameter, in order, as a call reads its arguments before it enters the
 * function. The body then reads the constant. A statement that only read the
 * name wouldn't do: Rolldown drops one, as it takes the read for having no
 * effect. A caller's own parameters are never captured.
 */
function argumentConstants(
    call: ESTree.CallExpression,
    params: string[],
    captured: boolean[]
): Piece[] {
    const constants: Piece[] = [];
    const args = call.arguments;
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (captured[index] && arg.type === 'Identifier') {
            constants.push({
                text: ` const ${params[index]} = ${arg.name};`,
                origin: arg.start,
                verbatim: false
            });
        }
    }
    return constants;
}

/**
 * Where a body's directives end. A statement before "use strict" would
 * disable it.
 */
function afterDirectives(body: ESTree.FunctionBody): number {
    let position = body.start + 1;
    for (const statement of body.body) {
        if (
            statement.type !== 'ExpressionStatement' ||
            statement.directive == null
        ) {
            break;
        }
        position = statement.end;
    }
    return position;
}

/** The callee `view[node]` of a call, if `node` names its method */
function calledMethod(
    node: Node,
    parent: Node | null,
    grandparent: Node | null
): ESTree.MemberExpression | undefined {
    if (
        parent?.type === 'MemberExpression' &&
        parent.computed &&
        parent.property === node &&
        grandparent?.type === 'CallExpression' &&
        grandparent.callee === parent
    ) {
        return parent;
    }
    return undefined;
}

function methodAccess(member: ESTree.MemberExpression, name: string): string {
    if (member.optional) {
        return '?.' + name;
    }

    // In 1.toString(), the dot belongs to the numeric literal.
    const { object } = member;
    if (object.type === 'Literal' && typeof object.value === 'number') {
        return ' .' + name;
    }
    return '.' + name;
}

/**
 * The names that a script can bind, but that mean something else where a copy
 * could read them: `eval` could turn an indirect call into a direct one, and
 * `arguments` would be the caller's. In an async function, `await` is an
 * operator, and in a generator, `yield` is. The others are reserved in strict
 * code, which a body can hold in a class or a function with a directive.
 */
const UNSUBSTITUTABLE = new Set([
    'arguments',
    'await',
    'eval',
    'implements',
    'interface',
    'let',
    'package',
    'private',
    'protected',
    'public',
    'static',
    'yield'
]);

/**
 * What each argument puts in the copied body: its name, the name of the
 * method that it passes, or the parameter's, where `argumentConstants()` reads
 * the argument into a constant of that name. A passed identifier must resolve
 * to the same binding even in a nested function, and even when a different
 * parameter becomes a local constant.
 */
function argumentNames(
    fn: ESTree.Function,
    params: string[],
    args: ESTree.Argument[],
    identifiers: Set<string>,
    {
        reassignable,
        captured
    }: { reassignable: Set<string>; captured: boolean[] }
): string[] {
    if (args.length !== params.length || fn.params.length > params.length) {
        throw new InlineError(
            'Expected an argument for each @inline parameter',
            fn.body?.start
        );
    }

    return args.map((arg, index) => {
        if (
            index >= fn.params.length &&
            arg.type === 'Literal' &&
            typeof arg.value === 'string'
        ) {
            if (!/^[a-zA-Z_$][\w$]*$/.test(arg.value)) {
                throw new InlineError('Invalid @inline method name', arg.start);
            }
            return arg.value;
        }
        if (arg.type !== 'Identifier') {
            throw new InlineError(
                'An @inline argument must be an identifier or a literal method name',
                arg.start
            );
        }

        const param = fn.params.at(index);
        if (param != null) {
            if (
                param.type !== 'Identifier' ||
                param.name !== arg.name ||
                arg.name !== params[index]
            ) {
                throw new InlineError(
                    'Expected wrapper parameters to be forwarded unchanged',
                    arg.start
                );
            }
        } else if (identifiers.has(arg.name) || params.includes(arg.name)) {
            throw new InlineError(
                `Conflicting @inline name ${arg.name}`,
                arg.start
            );
        } else if (UNSUBSTITUTABLE.has(arg.name)) {
            throw new InlineError(
                `An @inline argument cannot be ${arg.name}`,
                arg.start
            );
        } else if (reassignable.has(arg.name)) {
            throw new InlineError(
                `An @inline argument must be a constant: ${arg.name} is declared with let or var`,
                arg.start
            );
        }
        return captured[index] ? params[index] : arg.name;
    });
}
