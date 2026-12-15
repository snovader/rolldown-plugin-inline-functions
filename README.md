# rolldown-plugin-inline-functions

A [Rolldown](https://rolldown.rs) plugin that inlines the functions you mark
with `/* @inline */` into the functions that forward to them.

Write one implementation, and a small function for each variant of it, which
passes the implementation what differs. The build gives each variant a copy of
the implementation with its own constants, constructors and method names in
place, and removes the implementation. The source keeps one copy, and the bundle
is the code that you'd have written by hand for each variant.

The plugin inlines only what you mark, and only whole forwarding functions. If
it can't inline a marked function safely, the build fails.

## Quick start

Install it, beside rolldown 1.0 or later, on Node 24.13.1 or later:

```sh
npm install --save-dev rolldown-plugin-inline-functions
```

Add the plugin to `rolldown.config.ts`:

```ts
import { defineConfig } from 'rolldown';
import { inlineFunctions } from 'rolldown-plugin-inline-functions';

export default defineConfig({
    input: 'source/scales.ts',
    plugins: [inlineFunctions()]
});
```

Mark a function, as in `source/scales.ts`:

```ts
const DOUBLE = 2;
const TRIPLE = 3;

/* @inline */
function scaled(value: number, factor: number): number {
    return value * factor;
}

export function doubled(value: number): number {
    return scaled(value, DOUBLE);
}

export function tripled(value: number): number {
    return scaled(value, TRIPLE);
}
```

Build it:

```sh
npx rolldown -c
```

`dist/scales.js` has a copy of `scaled()` in each of its callers, and no
`scaled()`:

```js
// source/scales.ts
const DOUBLE = 2;
const TRIPLE = 3;
function doubled(value) {
	return value * DOUBLE;
}
function tripled(value) {
	return value * TRIPLE;
}
export { doubled, tripled };
```

## What it inlines

Mark a function with a comment that says only `@inline`, as `/* @inline */` or
`// @inline`, right before it. A marked function is a function declared in a
module and not exported, or a private instance method, as `#read()`. It is
synchronous, and its parameters are plain names.

Each of its callers has a body that is one call of it, and is:

- for a marked function, a function declared in the same module, or a method, an
  accessor or the constructor of a class declared in it, static or not;
- for a marked private method, an instance method, an accessor or the
  constructor of the same class.

- The caller passes its own parameters first, unchanged and in order.
- After them, it passes identifiers, such as a constant, a function or a
  constructor. Each replaces the parameter wherever the marked function reads
  it, in a nested function too. A property or a label of the same name stays as
  it is.
- A string literal names a method instead. Where the marked function calls
  `view[method](position)`, a caller that passes `'getInt8'` gets
  `view.getInt8(position)`.
- The caller returns the call. It may call the marked function as a statement if
  the function returns no value.

A copy reads an identifier where the function used its parameter, rather than
once at the call. So pass names whose values don't change: constants, functions,
classes, imports, and globals such as `Uint16Array`.

The marked function is removed, with its comment.

## What it rejects

The build fails, with the module and the position of what's wrong, rather than
leave a marked function as it is or change what it does:

| What                 | Rejected when                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The marked function  | It's exported, an arrow function, static, async or a generator. A parameter has a default, a pattern or `...`. It forwards to another marked function.                                                                                                                                                                                                                                                   |
| Its body             | It uses `arguments` or `eval`, calls itself, or, in a function, uses `this` or `new.target`. A nested function's own `this` and `arguments` are fine.                                                                                                                                                                                                                                                    |
| A replaced parameter | The body assigns to it, declares the name again, or uses it as `{ size }`. A method's name is used for anything but the method of a call.                                                                                                                                                                                                                                                                |
| An argument          | It's any expression but an identifier or a string literal. Its name is declared with `let` or `var`, or is used in the body. A caller's own parameters are reordered, renamed or left out.                                                                                                                                                                                                               |
| A caller             | It calls the function as a statement, and the function returns a value.                                                                                                                                                                                                                                                                                                                                  |
| Any other reference  | The function is called in a body with other statements, in an arrow function, a class's field or a nested class, passed as a value, exported, or its name is declared again anywhere in the module. A private method is called from a static method, or on another object than `this`. A function is called from a method in a CommonJS module or a script, whose functions aren't strict as a class is. |

To tell the plugin's failures from a build's others, look for an `InlineError`
among the errors of the error that the build throws. Rolldown adds the module's
`id` to it, and the line and column as `loc`:

```js
import { rolldown } from 'rolldown';
import { InlineError } from 'rolldown-plugin-inline-functions';

try {
    await rolldown(options);
} catch (error) {
    for (const unsafe of error.errors ?? []) {
        if (unsafe instanceof InlineError) {
            console.error(unsafe.id, unsafe.loc.line, unsafe.message);
        }
    }
}
```

## Options

```ts
inlineFunctions({
    include: /\/source\/.*\.ts$/,
    exclude: ['**/generated/**']
});
```

| Option    | Default                                   | Meaning                                              |
| --------- | ----------------------------------------- | ---------------------------------------------------- |
| `include` | `.js`, `.ts`, `.jsx`, `.tsx`, `.mjs`, ... | The modules that the plugin reads                    |
| `exclude` | What's in `node_modules`                  | The modules that it leaves alone, among the included |

Each takes a glob pattern, a regular expression, or an array of them, as
Rolldown's [hook filters](https://rolldown.rs/apis/plugin-api/hook-filters) do.
A regular expression is tested against a module's id with forward slashes. The
plugin parses only the modules that contain `@inline`.

## Source maps

The plugin returns a source map for each module that it changes. A copy of a
function's body maps to the function's own lines, so that a stack trace or a
breakpoint in a caller leads to the code that you wrote. What replaces a
parameter maps to the parameter.

## Build time

The plugin costs nothing for a module that doesn't mention `@inline`: Rolldown
filters it out by its code, without calling the plugin. A build of 200 such
modules of 200 lines took 20.4 ms without the plugin and 20.6 ms with it, which
is within the run's noise.

For a module that it transforms, the plugin parses the code again, checks it,
and writes a source map, in JavaScript, one module at a time. That took about 5
times as long as parsing the module alone, at any size:

| Module                             | Parse   | The plugin |
| ---------------------------------- | ------- | ---------- |
| 1,000 lines, 10 marked functions   | 0.65 ms | 2.95 ms    |
| 10,000 lines, 100 marked functions | 6.49 ms | 32.9 ms    |

The time follows a module's size, and hardly its count of marked functions: of
5,000 lines, a module with 100 took 1.17 times as long as one with 1. So mark
functions in the few modules that need it. A build of 200 modules of 200 lines
that each mark two functions took 146 ms with the plugin, and 21.5 ms without
it, where the functions stay as they are.

These are medians of 32 or 36 rounds on an Apple M2 Pro with Node 26.15.0 and
rolldown 1.5.0, from `yarn bench` and `yarn bench:build` in the repository,
which run on [benk](https://github.com/snovader/benk).

## License

MIT
