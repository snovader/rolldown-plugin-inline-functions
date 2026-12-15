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
    bindings: Bindings,
    brand?: string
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

    return (fn, call, className) => {
        if (className && identifiers.has(className)) {
            throw new InlineError(
                `@inline function ${name} could capture class name ${className}`,
                fn.start
            );
        }

        const args = call.arguments;
        const names = argumentNames(fn, params, args, identifiers, bindings);
        const statements = prelude(fn, call, params, bindings.eager, brand);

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
 * The statements that a copy runs before the body, as a call does before it
 * enters the function: a private call checks its receiver first, and then
 * each argument is read, in order. Only the names that might be uninitialized
 * are read here, into constants named as the parameters, so that the body
 * reads those. The caller `fn`'s own parameters are its arguments already.
 */
function prelude(
    fn: ESTree.Function,
    call: ESTree.CallExpression,
    params: string[],
    eager: Set<string>,
    brand: string | undefined
): Piece[] {
    const statements: Piece[] = [];
    if (brand) {
        statements.push({
            text: ` this.${brand};`,
            origin: call.start,
            verbatim: false
        });
    }

    const args = call.arguments;
    for (let index = fn.params.length; index < args.length; index++) {
        const arg = args[index];
        if (arg.type === 'Identifier' && eager.has(arg.name)) {
            statements.push({
                text: ` const ${params[index]} = ${arg.name};`,
                origin: arg.start,
                verbatim: false
            });
        }
    }
    return statements;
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
 * What each argument puts in the copied body: its own name, or the
 * parameter's, where `prelude()` reads the argument into a constant of that
 * name. A passed identifier must resolve to the same binding even in a nested
 * function and even when a different parameter becomes a local constant.
 */
function argumentNames(
    fn: ESTree.Function,
    params: string[],
    args: ESTree.Argument[],
    identifiers: Set<string>,
    { reassignable, eager }: Bindings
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
        } else if (arg.name === 'arguments' || arg.name === 'eval') {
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
        return eager.has(arg.name) ? params[index] : arg.name;
    });
}
