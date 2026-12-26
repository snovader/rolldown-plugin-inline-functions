import type { ESTree } from 'rolldown/utils';
import { isType, walkOwn, type Node } from './syntax.ts';

/** A function or method that `@inline` can mark */
export interface Declaration {
    /** Where the declaration starts, which a marker's comment precedes */
    start: number;
    end: number;
    fn: ESTree.Function;
    /**
     * The name that calls refer to it by, as `write` or `#read`. Only
     * module-local functions and private instance methods have one, and can be
     * inlined.
     */
    name?: string;
    /**
     * The name of a function that the module exports where it declares it,
     * which other modules can call. Rolldown gives every call of it one name
     * in a chunk, so its marks are applied there.
     */
    exported?: string;
}

export interface Caller {
    fn: ESTree.Function;
    /** A binding introduced when copying a module function into a class */
    className?: string;
}

/**
 * What can call one another by name: a module's functions, or a class's
 * instance methods
 */
export interface Scope {
    /** What the names are visible in: the program, or the class's body */
    root: Node;
    declarations: Declaration[];
    /**
     * The functions that a copy of a declaration's body can replace the body
     * of: the declarations, and others whose bodies run the same.
     */
    callers: Caller[];
}

/**
 * Keep private names local to their class, and module functions to their
 * module. In a chunk, which `chunk` says that the program is, Rolldown has
 * written each class as `var Name = class { … }`, and exports no function
 * where it's declared.
 */
export function scopes(program: ESTree.Program, chunk = false): Scope[] {
    const functions: Declaration[] = [];
    const callers: Caller[] = [];
    const all: Scope[] = [{ root: program, declarations: functions, callers }];
    // A class's body is strict, and a script's function isn't, so a copy of
    // one could run differently in the other
    const strict = program.sourceType === 'module';

    // A function reads no `this`, so any method can run its body
    const addClass = (node: ESTree.Class): void => {
        const members = methodsOf(node.body);
        all.push(classScope(node.body, members));
        if (strict) {
            for (const member of members) {
                callers.push({ fn: member.value, className: node.id?.name });
            }
        }
    };

    for (const statement of program.body) {
        const exported =
            statement.type === 'ExportNamedDeclaration' ||
            statement.type === 'ExportDefaultDeclaration';
        const node = exported ? statement.declaration : statement;

        if (node?.type === 'FunctionDeclaration') {
            callers.push({ fn: node });
            functions.push({
                start: statement.start,
                end: statement.end,
                fn: node,
                name: exported ? undefined : node.id?.name,
                exported: exported ? node.id?.name : undefined
            });
        } else if (node?.type === 'ClassDeclaration') {
            addClass(node);
        } else if (chunk && node?.type === 'VariableDeclaration') {
            for (const { init } of node.declarations) {
                if (init?.type === 'ClassExpression') {
                    addClass(init);
                }
            }
        }
    }
    return all;
}

function methodsOf(body: ESTree.ClassBody): ESTree.MethodDefinition[] {
    return body.body.filter(
        (member): member is ESTree.MethodDefinition =>
            member.type === 'MethodDefinition'
    );
}

/**
 * A private method's body reads the instance as `this`, as its class's other
 * methods, accessors and constructor do, and its static methods don't.
 */
function classScope(
    body: ESTree.ClassBody,
    members: ESTree.MethodDefinition[]
): Scope {
    const instance = members.filter(member => !member.static);
    const declarations = instance
        .filter(member => member.kind === 'method')
        .map((member): Declaration => ({
            start: member.start,
            end: member.end,
            fn: member.value,
            name:
                member.key.type === 'PrivateIdentifier'
                    ? '#' + member.key.name
                    : undefined
        }));

    return {
        root: body,
        declarations,
        callers: instance.map(member => ({ fn: member.value }))
    };
}

/** What a module's own names can hold when a caller passes them as arguments */
export interface Bindings {
    /**
     * The names declared with `let` or `var`, whose values can change between
     * a call and a later read
     */
    reassignable: Set<string>;
    /**
     * The names that might be uninitialized when a caller runs. A copy reads
     * one at the call, as the call did, rather than where the body uses it.
     */
    eager: Set<string>;
}

/**
 * What the names of a module can hold, or with `chunk`, of a chunk, where
 * Rolldown has written each class as `var Name = class { … }`: such a name
 * is no more reassignable there than the class's was in its module.
 */
export function moduleBindings(
    program: ESTree.Program,
    chunk = false
): Bindings {
    return {
        reassignable: reassignableNames(program, chunk),
        eager: uninitializedNames(program)
    };
}

type Statement = ESTree.Program['body'][number];

/** What a statement declares, or the statement itself: `export` holds one */
function declarationOf(statement: Statement): Node | null {
    return statement.type === 'ExportNamedDeclaration' ||
        statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;
}

function reassignableNames(
    program: ESTree.Program,
    chunk: boolean
): Set<string> {
    const names = new Set<string>();
    const classes = new Set<ESTree.VariableDeclarator>();
    for (const statement of program.body) {
        const node = declarationOf(statement);
        if (node?.type !== 'VariableDeclaration') {
            continue;
        }

        if (node.kind === 'let') {
            addDeclaredNames(node, names);
        } else if (chunk && node.kind === 'var') {
            for (const declarator of node.declarations) {
                if (declarator.init?.type === 'ClassExpression') {
                    classes.add(declarator);
                }
            }
        }
    }

    // A var in a block or a loop still belongs to the module.
    const visit = (node: Node): boolean | void => {
        if (node.type === 'StaticBlock' || node.type === 'TSModuleBlock') {
            return false;
        }
        if (node.type === 'VariableDeclaration' && node.kind === 'var') {
            for (const declarator of node.declarations) {
                if (!classes.has(declarator)) {
                    addBoundNames(declarator.id, names);
                }
            }
        }
    };
    walkOwn(program, visit, false);

    return names;
}

/**
 * The names that might be uninitialized when a caller runs, since the module's
 * code can run before their declarations do. Two kinds are known to be ready:
 * a function, which is hoisted, and a constant that's set to a literal before
 * anything of the module can run. Every other declaration counts, whatever its
 * kind, so that one the plugin hasn't met is read at the call too.
 */
function uninitializedNames(program: ESTree.Program): Set<string> {
    const names = new Set<string>();
    // In a cycle, an importer can call an exported function before this
    // module runs at all.
    let mayHaveRun = program.body.some(importsModule);

    for (const statement of program.body) {
        const node = declarationOf(statement);
        if (
            node == null ||
            node.type === 'FunctionDeclaration' ||
            isType(node)
        ) {
            continue;
        }

        if (node.type === 'ImportDeclaration') {
            for (const specifier of node.specifiers) {
                names.add(specifier.local.name);
            }
        } else if (node.type === 'VariableDeclaration') {
            // A reassignable name counts too, though it's rejected first
            for (const declarator of node.declarations) {
                mayHaveRun ||= !isLiteralConstant(declarator);
                if (mayHaveRun) {
                    addBoundNames(declarator.id, names);
                }
            }
        } else {
            mayHaveRun = true;
            // A class, an enum, a namespace, or a declaration yet to be met
            if ('id' in node && node.id?.type === 'Identifier') {
                names.add(node.id.name);
            }
        }
    }
    return names;
}

function importsModule(statement: Statement): boolean {
    return (
        statement.type === 'ImportDeclaration' ||
        statement.type === 'ExportAllDeclaration' ||
        (statement.type === 'ExportNamedDeclaration' &&
            statement.source != null)
    );
}

/** Whether a declarator is `name = literal`, which runs none of the module */
function isLiteralConstant(declarator: ESTree.VariableDeclarator): boolean {
    return (
        declarator.id.type === 'Identifier' &&
        declarator.init?.type === 'Literal'
    );
}

function addDeclaredNames(
    declaration: ESTree.VariableDeclaration,
    names: Set<string>
): void {
    for (const declarator of declaration.declarations) {
        addBoundNames(declarator.id, names);
    }
}

/** Adds the names that a parameter or a declarator's pattern binds */
export function addBoundNames(pattern: Node, names: Set<string>): void {
    switch (pattern.type) {
        case 'Identifier':
            names.add(pattern.name);
            break;
        case 'ObjectPattern':
            for (const property of pattern.properties) {
                addBoundNames(
                    property.type === 'Property' ? property.value : property,
                    names
                );
            }
            break;
        case 'ArrayPattern':
            for (const element of pattern.elements) {
                if (element != null) {
                    addBoundNames(element, names);
                }
            }
            break;
        case 'AssignmentPattern':
            addBoundNames(pattern.left, names);
            break;
        case 'RestElement':
            addBoundNames(pattern.argument, names);
            break;
        default:
            break;
    }
}
