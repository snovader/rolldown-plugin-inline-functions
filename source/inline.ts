import { RolldownMagicString } from 'rolldown';
import { parseSync, Visitor, type ESTree } from 'rolldown/utils';
import { scopes, type Declaration } from './declarations.ts';
import { template } from './specialization.ts';

/** Expand the annotated helpers of one TypeScript module. */
export function inline(
    code: string,
    id: string,
    output = new RolldownMagicString(code)
): RolldownMagicString {
    // The transform hook's AST lacks the comments that mark helpers.
    const { program, comments, errors } = parseSync(id, code);
    if (errors.length > 0) {
        throw new Error(errors[0].message);
    }

    const markers = new Map<number, number>();
    for (const comment of comments) {
        if (comment.value.trim() === '@inline') {
            const start = comment.end + code.slice(comment.end).search(/\S/);
            markers.set(start, comment.start);
        }
    }

    for (const group of scopes(program)) {
        for (const { start, fn, helper } of group) {
            const marker = markers.get(start);
            if (marker == null || helper == null) {
                continue;
            }

            markers.delete(start);
            expandHelper(output, program, group, helper, fn);
            output.remove(marker, fn.end);
        }
    }
    if (markers.size > 0) {
        throw new Error(
            'Expected a local function or private instance method after @inline'
        );
    }
    return output;
}

function expandHelper(
    output: RolldownMagicString,
    program: ESTree.Program,
    group: Declaration[],
    name: string,
    helper: ESTree.Function
): void {
    if (helper.async || helper.generator || helper.body == null) {
        throw new Error(`Expected a synchronous body for ${name}`);
    }

    const params = helper.params.map(parameter => {
        if (parameter.type !== 'Identifier') {
            throw new Error(`Expected simple parameters in ${name}`);
        }
        return parameter.name;
    });

    const expand = template(output.original, program, helper.body, params);
    const calls = new Set<ESTree.Node>();
    for (const { fn } of group) {
        const body = fn.body;
        if (body == null || body.body.length !== 1) {
            continue;
        }

        const statement = body.body[0];
        const call =
            statement.type === 'ReturnStatement'
                ? statement.argument
                : statement.type === 'ExpressionStatement'
                  ? statement.expression
                  : null;
        if (
            call?.type !== 'CallExpression' ||
            calleeName(call.callee) !== name
        ) {
            continue;
        }

        if (
            statement.type === 'ExpressionStatement' &&
            helper.returnType?.typeAnnotation.type !== 'TSVoidKeyword'
        ) {
            throw new Error(`Expected a return of ${name}()`);
        }
        calls.add(call.callee);
        output.overwrite(body.start, body.end, expand(fn, call.arguments));
    }

    // Removing a private declaration makes an unexpanded reference a syntax
    // error. Check ordinary names too, since they could resolve to a global.
    if (helper.id != null) {
        new Visitor({
            Identifier(node) {
                if (
                    node.name === name &&
                    node !== helper.id &&
                    !calls.has(node)
                ) {
                    throw new Error(
                        `Unsupported reference to @inline function ${name}`
                    );
                }
            }
        }).visit(program);
    }
}

function calleeName(callee: ESTree.Node): string | undefined {
    if (callee.type === 'Identifier') {
        return callee.name;
    }
    if (
        callee.type === 'MemberExpression' &&
        callee.object.type === 'ThisExpression' &&
        callee.property.type === 'PrivateIdentifier'
    ) {
        return '#' + callee.property.name;
    }
    return undefined;
}
