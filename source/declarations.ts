import type { ESTree } from 'rolldown/utils';
import { walkOwn, type Node } from './syntax.ts';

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
}

interface Caller {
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

/** Keep private names local to their class, and module functions to their module. */
export function scopes(program: ESTree.Program): Scope[] {
    const functions: Declaration[] = [];
    const callers: Caller[] = [];
    const all: Scope[] = [{ root: program, declarations: functions, callers }];
    // A class's body is strict, and a script's function isn't, so a copy of
    // one could run differently in the other
    const strict = program.sourceType === 'module';

    for (const statement of program.body) {
        const exported = statement.type === 'ExportNamedDeclaration';
        const node = exported ? statement.declaration : statement;

        if (node?.type === 'FunctionDeclaration') {
            callers.push({ fn: node });
            functions.push({
                start: statement.start,
                end: statement.end,
                fn: node,
                name: exported ? undefined : node.id?.name
            });
        } else if (node?.type === 'ClassDeclaration') {
            const members = methodsOf(node.body);
            all.push(classScope(node.body, members));
            // A function reads no `this`, so any method can run its body
            if (strict) {
                for (const member of members) {
                    callers.push({
                        fn: member.value,
                        className: node.id?.name
                    });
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

export interface Bindings {
    reassignable: Set<string>;
    /** Names whose initialization might still be pending at the call */
    capture: Set<string>;
}

export function moduleBindings(program: ESTree.Program): Bindings {
    const reassignable = new Set<string>();
    // A var in a block or a loop still belongs to the module.
    walkOwn(
        program,
        node => {
            if (node.type === 'StaticBlock' || node.type === 'TSModuleBlock') {
                return false;
            }
            if (node.type === 'VariableDeclaration' && node.kind === 'var') {
                for (const declarator of node.declarations) {
                    addBoundNames(declarator.id, reassignable);
                }
            }
        },
        false
    );

    // In a cycle, an import can call an exported function before this
    // module runs at all. Otherwise leading literal constants are ready
    // before any code can call a forwarder.
    const capture = new Set<string>();
    let canRun = program.body.some(
        statement =>
            statement.type === 'ImportDeclaration' ||
            statement.type === 'ExportAllDeclaration' ||
            (statement.type === 'ExportNamedDeclaration' &&
                statement.source != null)
    );
    for (const statement of program.body) {
        const node =
            statement.type === 'ExportNamedDeclaration'
                ? statement.declaration
                : statement;
        if (node == null || node.type === 'FunctionDeclaration') {
            continue;
        }
        if (node.type === 'VariableDeclaration') {
            for (const declarator of node.declarations) {
                canRun ||=
                    declarator.id.type !== 'Identifier' ||
                    declarator.init?.type !== 'Literal';
                if (node.kind === 'let') {
                    addBoundNames(declarator.id, reassignable);
                } else if (node.kind === 'const' && canRun) {
                    addBoundNames(declarator.id, capture);
                }
            }
            continue;
        }

        canRun = true;
        if (node.type === 'ClassDeclaration' && node.id != null) {
            capture.add(node.id.name);
        } else if (node.type === 'ImportDeclaration') {
            for (const specifier of node.specifiers) {
                capture.add(specifier.local.name);
            }
        }
    }
    return { reassignable, capture };
}

function addBoundNames(pattern: Node, names: Set<string>): void {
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
