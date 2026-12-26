// Helpers with one call each, which a minifier folds into the caller

/* @noinline */
export function assertReadable(bytes: Uint8Array, offset: number): void {
    if (!(
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset <= bytes.length - 4
    )) {
        throw new RangeError(
            `Expected 4 bytes at ${offset} of ${bytes.length}`
        );
    }
}

/* @noinline */
export function loadInt32(bytes: Uint8Array, offset: number): number {
    return (
        bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)
    );
}
