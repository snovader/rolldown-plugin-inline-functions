import type { ESTree } from 'rolldown/utils';

export interface Declaration {
    start: number;
    fn: ESTree.Function;
    /** Only module-local functions and private instance methods can be inlined. */
    helper?: string;
}

/** Keep private names local to their class, and module functions to their module. */
export function scopes(program: ESTree.Program): Declaration[][] {
    const functions: Declaration[] = [];
    const groups = [functions];
    for (const statement of program.body) {
        const exported = statement.type === 'ExportNamedDeclaration';
        const node = exported ? statement.declaration : statement;
        if (node?.type === 'FunctionDeclaration') {
            functions.push({
                start: statement.start,
                fn: node,
                helper: exported ? undefined : node.id?.name
            });
        } else if (node?.type === 'ClassDeclaration') {
            const methods: Declaration[] = [];
            for (const member of node.body.body) {
                if (
                    member.type !== 'MethodDefinition' ||
                    member.static ||
                    member.kind !== 'method'
                ) {
                    continue;
                }
                methods.push({
                    start: member.start,
                    fn: member.value,
                    helper:
                        member.key.type === 'PrivateIdentifier'
                            ? '#' + member.key.name
                            : undefined
                });
            }
            groups.push(methods);
        }
    }
    return groups;
}
