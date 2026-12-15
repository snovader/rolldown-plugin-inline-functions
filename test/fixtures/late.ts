// A caller that runs before the constant that it passes is initialized

/* @inline */
function later(value: number): () => number {
    return () => value;
}

function early(): () => number {
    return later(LATE);
}

let result: () => number | string;
try {
    result = early();
} catch {
    result = () => 'threw';
}

const LATE = 123;

export function run(): number | string {
    return result();
}
