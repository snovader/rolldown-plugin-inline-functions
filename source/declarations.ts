import type { ESTree } from 'rolldown/utils';
import type { Node } from './syntax.ts';

/** A function or method that can forward to an `@inline` one, or be one */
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

/**
 * The functions and methods that can call one another by name: a module's
 * functions, or a class's instance methods
 */
export interface Scope {
    /** What the names are visible in: the program, or the class's body */
    root: Node;
    declarations: Declaration[];
}

/** Keep private names local to their class, and module functions to their module. */
export function scopes(program: ESTree.Program): Scope[] {
    const functions: Declaration[] = [];
    const all: Scope[] = [{ root: program, declarations: functions }];

    for (const statement of program.body) {
        const exported = statement.type === 'ExportNamedDeclaration';
        const node = exported ? statement.declaration : statement;

        if (node?.type === 'FunctionDeclaration') {
            functions.push({
                start: statement.start,
                end: statement.end,
                fn: node,
                name: exported ? undefined : node.id?.name
            });
        } else if (node?.type === 'ClassDeclaration') {
            all.push({ root: node.body, declarations: methods(node.body) });
        }
    }
    return all;
}

function methods(body: ESTree.ClassBody): Declaration[] {
    const declarations: Declaration[] = [];
    for (const member of body.body) {
        if (
            member.type !== 'MethodDefinition' ||
            member.static ||
            member.kind !== 'method'
        ) {
            continue;
        }

        declarations.push({
            start: member.start,
            end: member.end,
            fn: member.value,
            name:
                member.key.type === 'PrivateIdentifier'
                    ? '#' + member.key.name
                    : undefined
        });
    }
    return declarations;
}

/**
 * The names that a module declares with `let` or `var`, whose values can
 * change between a call and a later read
 */
export function reassignableNames(program: ESTree.Program): Set<string> {
    const names = new Set<string>();
    for (const statement of program.body) {
        const node =
            statement.type === 'ExportNamedDeclaration'
                ? statement.declaration
                : statement;
        if (
            node?.type !== 'VariableDeclaration' ||
            (node.kind !== 'let' && node.kind !== 'var')
        ) {
            continue;
        }

        for (const declarator of node.declarations) {
            addBoundNames(declarator.id, names);
        }
    }
    return names;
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
