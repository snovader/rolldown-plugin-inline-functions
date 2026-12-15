/**
 * A use of `@inline` that the plugin can't expand safely. `position` is the
 * offset in the module's code of what the message is about.
 *
 * A build that fails on one has it among its error's `errors`, where Rolldown
 * has added the module's `id`, and the position's line and column as `loc`.
 */
export class InlineError extends Error {
    readonly position: number | undefined;

    constructor(message: string, position?: number) {
        super(message);
        this.name = 'InlineError';
        this.position = position;
    }
}
