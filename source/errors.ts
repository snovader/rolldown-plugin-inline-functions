/**
 * A use of `@inline` that the plugin can't expand safely. `position` is the
 * offset in the module's code of what the message is about.
 */
export class InlineError extends Error {
    readonly position: number | undefined;

    constructor(message: string, position?: number) {
        super(message);
        this.name = 'InlineError';
        this.position = position;
    }
}
