import type { ESTree } from 'rolldown/utils';

export type Node = ESTree.Node;

/**
 * Called with each node, the node that holds it, the property of that node
 * that it's in, and that node's own holder. Returns false to skip the node's
 * children.
 */
export type Visit = (
    node: Node,
    parent: Node | null,
    key: string,
    grandparent: Node | null
) => boolean | void;

function isNode(value: unknown): value is Node {
    return (
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { type?: unknown }).type === 'string'
    );
}

/** Visits `node` and what's under it, in the order of the source. */
export function walk(
    node: Node,
    visit: Visit,
    parent: Node | null = null,
    key = '',
    grandparent: Node | null = null
): void {
    if (visit(node, parent, key, grandparent) === false) {
        return;
    }

    // Without an array of the node's entries, which a module's every node
    // would allocate for every walk
    const children = node as unknown as Record<string, unknown>;
    for (const childKey in children) {
        const value = children[childKey];
        if (Array.isArray(value)) {
            for (const item of value) {
                if (isNode(item)) {
                    walk(item, visit, node, childKey, parent);
                }
            }
        } else if (isNode(value)) {
            walk(value, visit, node, childKey, parent);
        }
    }
}

/** TypeScript's nodes that hold expressions or declare values, among its types */
const VALUE_NODES = new Set([
    'TSAsExpression',
    'TSDeclareFunction',
    'TSEmptyBodyFunctionExpression',
    'TSEnumBody',
    'TSEnumDeclaration',
    'TSEnumMember',
    'TSExportAssignment',
    'TSExternalModuleReference',
    'TSImportEqualsDeclaration',
    'TSInstantiationExpression',
    'TSModuleBlock',
    'TSModuleDeclaration',
    'TSNonNullExpression',
    'TSParameterProperty',
    'TSSatisfiesExpression',
    'TSTypeAssertion'
]);

/** Whether a node is a type, which names no value, and which Rolldown strips */
export function isType(node: Node): boolean {
    return node.type.startsWith('TS') && !VALUE_NODES.has(node.type);
}

/**
 * Visits value expressions in their runtime positions. A TypeScript
 * assertion can wrap a write just as it can wrap a read.
 */
export function walkValues(node: Node, visit: Visit): void {
    function value(
        child: Node,
        parent: Node | null,
        key: string,
        grandparent: Node | null
    ): boolean | void {
        if (isType(child)) {
            return false;
        }
        switch (child.type) {
            case 'ParenthesizedExpression':
            case 'TSAsExpression':
            case 'TSInstantiationExpression':
            case 'TSNonNullExpression':
            case 'TSSatisfiesExpression':
            case 'TSTypeAssertion':
                walk(child.expression, value, parent, key, grandparent);
                return false;
            default:
                return visit(child, parent, key, grandparent);
        }
    }

    walk(node, value);
}

/**
 * Visits what runs with a function's own `this`, `arguments` and `return`:
 * its body apart from the functions inside it. Arrow functions share the
 * first two, and are visited unless `arrows` is false.
 */
export function walkOwn(body: Node, visit: Visit, arrows = true): void {
    walkValues(body, (node, parent, key, grandparent) => {
        if (
            node.type === 'FunctionDeclaration' ||
            node.type === 'FunctionExpression' ||
            (!arrows && node.type === 'ArrowFunctionExpression')
        ) {
            return false;
        }
        return visit(node, parent, key, grandparent);
    });
}

/**
 * What an identifier is where it stands:
 *
 * - `name`: a property's or a label's name, which refers to no binding.
 * - `read`: an expression that reads a binding, which another expression can
 *   stand in for.
 * - `other`: a declaration, an assignment's target, or a position that the
 *   plugin doesn't know, each of which it takes for unsafe to rewrite.
 */
export type Role = 'name' | 'read' | 'other';

/** The properties of each node that hold an expression that's only read */
const READS: Record<string, string[] | undefined> = {
    ArrayExpression: ['elements'],
    ArrowFunctionExpression: ['body'],
    AssignmentExpression: ['right'],
    AssignmentPattern: ['right'],
    AwaitExpression: ['argument'],
    BinaryExpression: ['left', 'right'],
    CallExpression: ['callee', 'arguments'],
    ChainExpression: ['expression'],
    ClassDeclaration: ['superClass'],
    ClassExpression: ['superClass'],
    ConditionalExpression: ['test', 'consequent', 'alternate'],
    Decorator: ['expression'],
    DoWhileStatement: ['test'],
    ExpressionStatement: ['expression'],
    ForInStatement: ['right'],
    ForOfStatement: ['right'],
    ForStatement: ['init', 'test', 'update'],
    IfStatement: ['test'],
    ImportExpression: ['source', 'options'],
    LogicalExpression: ['left', 'right'],
    MemberExpression: ['object'],
    NewExpression: ['callee', 'arguments'],
    PropertyDefinition: ['value'],
    ReturnStatement: ['argument'],
    SequenceExpression: ['expressions'],
    SpreadElement: ['argument'],
    SwitchCase: ['test'],
    SwitchStatement: ['discriminant'],
    TemplateLiteral: ['expressions'],
    ThrowStatement: ['argument'],
    UnaryExpression: ['argument'],
    VariableDeclarator: ['init'],
    WhileStatement: ['test'],
    YieldExpression: ['argument']
};

/** The properties of each node that hold a name, which refers to no binding */
const NAMES: Record<string, string[] | undefined> = {
    BreakStatement: ['label'],
    ContinueStatement: ['label'],
    ExportSpecifier: ['exported'],
    ImportAttribute: ['key'],
    ImportSpecifier: ['imported'],
    LabeledStatement: ['label'],
    MetaProperty: ['meta', 'property']
};

/** The nodes whose `key` is a name unless it's computed, as `a.b` and `{ b: 1 }` */
const KEYED = new Set([
    'AccessorProperty',
    'MethodDefinition',
    'PropertyDefinition',
    'TSAbstractAccessorProperty',
    'TSAbstractMethodDefinition',
    'TSAbstractPropertyDefinition'
]);

/** The role of an identifier in the property `key` of `parent`. */
export function roleOf(
    parent: Node | null,
    key: string,
    grandparent: Node | null
): Role {
    if (parent == null) {
        return 'other';
    }

    // A JSX tag or the root of a dotted tag can refer to a value. A
    // substitution could turn a component into an intrinsic element.
    if (parent.type === 'JSXMemberExpression') {
        return key === 'object' ? 'other' : 'name';
    }
    if (parent.type === 'JSXAttribute' || parent.type === 'JSXNamespacedName') {
        return 'name';
    }
    if (parent.type === 'MemberExpression' && key === 'property') {
        return parent.computed ? 'read' : 'name';
    }
    if (KEYED.has(parent.type) && key === 'key') {
        return (parent as { computed?: boolean }).computed ? 'read' : 'name';
    }
    if (parent.type === 'Property') {
        return propertyRole(parent, key, grandparent);
    }

    if (NAMES[parent.type]?.includes(key)) {
        return 'name';
    }
    return READS[parent.type]?.includes(key) ? 'read' : 'other';
}

/**
 * In `{ a: b }`, `a` is a name, and `b` is read in an object, but bound in a
 * pattern. The shorthand `{ a }` is both at once, so that replacing it would
 * rename the property.
 */
function propertyRole(
    property: Extract<Node, { type: 'Property' }>,
    key: string,
    holder: Node | null
): Role {
    if (property.shorthand) {
        return 'other';
    }
    if (key === 'key') {
        return property.computed ? 'read' : 'name';
    }
    return holder?.type === 'ObjectExpression' ? 'read' : 'other';
}
