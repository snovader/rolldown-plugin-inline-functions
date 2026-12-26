import type { ESTree } from 'rolldown/utils';
import { addBoundNames } from './declarations.ts';
import { walk, type Node } from './syntax.ts';

type Ranges = Map<string, ESTree.Span[]>;

type AnyFunction = ESTree.Function | ESTree.ArrowFunctionExpression;

/** What holds the `var` declarations inside it: a function, or a static block */
type VarScope = AnyFunction | ESTree.StaticBlock;

/**
 * Where a chunk declares each of `names` again, below its top level: for each
 * name, the ranges of the code in which the name means that local, and not
 * the chunk's function. A chunk has other modules' code, and packages', where
 * a parameter or a variable can have the name of a marked function.
 *
 * A range is never wider than the local's scope, so that a reference to the
 * chunk's function is never taken for one to a local: a reference outside
 * every range is still rejected. It's narrower where that's simpler: a
 * declaration in a `switch` reaches only its own case here, and one that this
 * doesn't know gets no range.
 *
 * The chunk is a module, whose code is strict: a function that a block
 * declares is the block's.
 */
export function shadowedRanges(root: Node, names: Set<string>): Ranges {
    const ranges: Ranges = new Map();
    // The scopes around the node that the walk is at, the innermost last
    const varScopes: VarScope[] = [];

    const add = (
        pattern: Node | null,
        range: ESTree.Span | undefined
    ): void => {
        if (pattern == null || range == null) {
            return;
        }
        const bound = new Set<string>();
        addBoundNames(pattern, bound);
        for (const name of bound) {
            if (!names.has(name)) {
                continue;
            }
            const found = ranges.get(name);
            if (found == null) {
                ranges.set(name, [range]);
            } else {
                found.push(range);
            }
        }
    };

    walk(root, (node, parent, key) => {
        // The walk is in the source's order, so a scope that ends before the
        // node isn't around it
        while (
            varScopes.length > 0 &&
            varScopes[varScopes.length - 1].end <= node.start
        ) {
            varScopes.pop();
        }

        switch (node.type) {
            case 'FunctionDeclaration':
                add(node.id, blockOf(parent));
                addParameters(node, add);
                varScopes.push(node);
                break;
            case 'FunctionExpression':
                // The name of a function expression is its own
                add(node.id, node);
                addParameters(node, add);
                varScopes.push(node);
                break;
            case 'ArrowFunctionExpression':
                addParameters(node, add);
                varScopes.push(node);
                break;
            case 'StaticBlock':
                varScopes.push(node);
                break;
            case 'ClassDeclaration':
                add(node.id, blockOf(parent));
                break;
            case 'ClassExpression':
                add(node.id, node);
                break;
            case 'CatchClause':
                add(node.param, node);
                break;
            case 'VariableDeclaration': {
                const range =
                    node.kind === 'var'
                        ? varRangeOf(varScopes.at(-1))
                        : lexicalRangeOf(parent, key);
                for (const declarator of node.declarations) {
                    add(declarator.id, range);
                }
                break;
            }
            default:
                break;
        }
    });
    return ranges;
}

/**
 * A function's parameters reach from the first of them to the function's
 * end, which leaves out the function's own name
 */
function addParameters(
    fn: AnyFunction,
    add: (pattern: Node, range: ESTree.Span) => void
): void {
    if (fn.params.length === 0) {
        return;
    }
    const range = { start: fn.params[0].start, end: fn.end };
    for (const param of fn.params) {
        add(param, range);
    }
}

/** A block that a declaration in it belongs to, which the top level isn't */
function blockOf(parent: Node | null): ESTree.Span | undefined {
    return parent?.type === 'BlockStatement' ||
        parent?.type === 'StaticBlock' ||
        parent?.type === 'SwitchCase'
        ? parent
        : undefined;
}

/** What a `let` or a `const` reaches: its block, or the loop that it heads */
function lexicalRangeOf(
    parent: Node | null,
    key: string
): ESTree.Span | undefined {
    const heads =
        (parent?.type === 'ForStatement' && key === 'init') ||
        ((parent?.type === 'ForInStatement' ||
            parent?.type === 'ForOfStatement') &&
            key === 'left');
    return heads ? parent : blockOf(parent);
}

/**
 * What a `var` reaches: the body of the function around it, but not the
 * function's parameters, or the static block. At the top level, it's the
 * chunk's own.
 */
function varRangeOf(scope: VarScope | undefined): ESTree.Span | undefined {
    if (scope == null || scope.type === 'StaticBlock') {
        return scope;
    }
    return scope.body ?? undefined;
}
