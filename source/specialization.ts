import { RolldownMagicString } from 'rolldown';
import { Visitor, type ESTree } from 'rolldown/utils';

/**
 * Locate parameter reads once. Only the extra arguments need substitution.
 * Reject uses outside known expression positions, such as a binding or a
 * property name, and names that the helper could capture.
 */
export function template(
    code: string,
    program: ESTree.Program,
    body: ESTree.FunctionBody,
    params: string[]
): (fn: ESTree.Function, args: ESTree.Argument[]) => string {
    const reads = new Set<ESTree.Node>();
    const methods = new Map<ESTree.Node, ESTree.MemberExpression>();
    const identifiers = new Set<string>();
    const uses: Array<{ node: ESTree.Node; index: number }> = [];
    new Visitor({
        AssignmentExpression(node) {
            reads.add(node.right);
        },
        BinaryExpression(node) {
            reads.add(node.left);
            reads.add(node.right);
        },
        NewExpression(node) {
            reads.add(node.callee);
        },
        CallExpression(node) {
            const { callee } = node;
            reads.add(callee);
            if (callee.type === 'MemberExpression' && callee.computed) {
                methods.set(callee.property, callee);
            }
            for (const arg of node.arguments) {
                reads.add(arg);
            }
        },
        Identifier(node) {
            identifiers.add(node.name);
            const index = params.indexOf(node.name);
            if (index >= 0) {
                uses.push({ node, index });
            }
        }
    }).visit({ ...program, body: body.body });

    const source = code.slice(body.start, body.end);
    return (fn, args) => {
        const names = argumentNames(fn, params, args, identifiers);
        const result = new RolldownMagicString(source, { offset: -body.start });
        for (const { node, index } of uses) {
            if (index < fn.params.length) {
                continue;
            }
            const method = methods.get(node);
            if (method != null && args[index].type === 'Literal') {
                // Keep the receiver so the call still binds the same `this`.
                result.overwrite(
                    method.object.end,
                    method.end,
                    methodAccess(method, names[index])
                );
            } else if (reads.has(node) && args[index].type === 'Identifier') {
                result.overwrite(node.start, node.end, names[index]);
            } else {
                throw new Error(
                    `Unsupported use of @inline parameter ${params[index]}`
                );
            }
        }
        return result.toString();
    };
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

/** The wrapper cannot introduce local bindings into the copied body. */
function argumentNames(
    fn: ESTree.Function,
    params: string[],
    args: ESTree.Argument[],
    identifiers: Set<string>
): string[] {
    if (args.length !== params.length || fn.params.length > params.length) {
        throw new Error('Expected an argument for each @inline parameter');
    }

    return args.map((arg, index) => {
        if (
            index >= fn.params.length &&
            arg.type === 'Literal' &&
            typeof arg.value === 'string'
        ) {
            if (!/^[a-zA-Z_$][\w$]*$/.test(arg.value)) {
                throw new Error('Invalid @inline method name');
            }
            return arg.value;
        }
        if (arg.type !== 'Identifier') {
            throw new Error(
                'An @inline argument must be an identifier or a literal method name'
            );
        }

        const param = fn.params.at(index);
        if (param != null) {
            if (
                param.type !== 'Identifier' ||
                param.name !== arg.name ||
                arg.name !== params[index]
            ) {
                throw new Error(
                    'Expected wrapper parameters to be forwarded unchanged'
                );
            }
        } else if (identifiers.has(arg.name)) {
            throw new Error(`Conflicting @inline name ${arg.name}`);
        }
        return arg.name;
    });
}
