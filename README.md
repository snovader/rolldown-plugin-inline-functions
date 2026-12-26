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

A second mark, `/* @noinline */`, does the opposite for the bundle's users. It
[keeps a function out of line](#keeping-a-function-out-of-line) when they minify
the bundle.

## Quick start

Install it, beside rolldown 1.6 or later, on Node 24.13.1 or later:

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
`// @inline`, right before it. A doc comment that says only that, as
`/** @inline */`, marks a function too. Before a type it's left alone, since a
documentation tool can have a tag of that name for types. A comment that says
more, such as a doc comment with a description, is no mark. A marked function is
a function declared in a module, or a private instance method, as `#read()`. It
is synchronous, and its parameters are plain names. A function that the module
exports where it declares it is inlined [across modules](#across-modules).

A caller of a marked function can be another function in the module or a method,
accessor or constructor of a class declared there. A caller of a marked private
method must be an instance method, accessor or constructor of the same class.

The caller's body is one call to the marked function.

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

Pass names whose values don't change. A copy can read a name wherever the
function used its parameter. If a name might still be uninitialized when the
caller runs, the copy reads it into a local constant first: an import, which an
import cycle can leave uninitialized, or a name that the module declares after
code that runs. That keeps the original timing of the read, even if only a
closure uses the value. Functions are always ready, and so are constants that
the module sets to literals before any of its other code. The option
`checkInitialized: false` leaves the constants out.

A name that the module doesn't declare, such as a global, is read only where the
function used its parameter. If no such global exists, the call throws
`ReferenceError`. The copy throws it only when it reaches the use, and `typeof`
of the parameter gives `'undefined'` instead.

The marked function and its comment disappear. For a private method, the class
gets one empty private method shared by the copies. Each copy reads that method
before its arguments so a call with the wrong receiver still throws `TypeError`,
even through a proxy. The method also keeps a private member on each instance. A
base class's constructor can return an object that the class has already
constructed, and the class still throws `TypeError` for it. The option
`checkReceiver: false` leaves out the method and the check.

## Across modules

Mark a function that a module exports, as `export function read()`, and the
plugin inlines it into its callers in every module of the bundle. A caller
imports it in any way that Rolldown resolves: by its name, by another name, in a
namespace, or through a re-export or `export *`.

In `source/bytes.ts`:

```ts
/* @noinline */
export function assertReadable(bytes: Uint8Array, offset: number): void {
    if (!(offset >= 0 && offset <= bytes.length - 2)) {
        throw new RangeError(`Expected 2 bytes at ${offset}`);
    }
}

/* @inline */
export function read(
    bytes: Uint8Array,
    offset: number,
    mask: number
): number {
    assertReadable(bytes, offset);
    return (bytes[offset] | (bytes[offset + 1] << 8)) & mask;
}
```

In `source/reads.ts`, the build's input:

```ts
import { read } from './bytes.ts';

const WORD = 0xffff;

export function readUint16(bytes: Uint8Array, offset: number): number {
    return read(bytes, offset, WORD);
}

export function readUint15(bytes: Uint8Array, offset: number): number {
    return read(bytes, offset, 0x7fff);
}
```

The bundle has a copy of `read()` in each caller. It's shown without the
comments that name the modules:

```js
function assertReadable(bytes, offset) {
	if (!(offset >= 0 && offset <= bytes.length - 2)) throw new RangeError(`Expected 2 bytes at ${offset}`);
}
const WORD = 65535;
function readUint16(bytes, offset) {
	/* @__NOINLINE__ */ assertReadable(bytes, offset);
	return (bytes[offset] | bytes[offset + 1] << 8) & WORD;
}
function readUint15(bytes, offset) {
	/* @__NOINLINE__ */ assertReadable(bytes, offset);
	return (bytes[offset] | bytes[offset + 1] << 8) & 32767;
}
export { readUint15, readUint16 };
```

The plugin inlines an exported function in the chunk that Rolldown writes,
rather than in its module. There, the function and its callers are in one scope,
so its body may use anything of its own module, exported or not. The rules of
[What it inlines](#what-it-inlines) apply, with these differences:

- An argument may also be a number, a bigint, a boolean, `null`, a string or a
  negative number. Rolldown writes the value of a constant where a caller passed
  the constant, as `scaled(value, 2)`. The literal replaces the parameter where
  the function reads it.
- A class is a caller as Rolldown writes it, `var Reader = class { … }`, and can
  be an argument, though a name that the chunk declares with `var` otherwise
  can't.
- A chunk has the code of other modules and of packages, where a parameter or a
  variable can have the function's name. The plugin leaves such a local and its
  uses alone. A use of the name that no local reaches is still rejected.
- Only a call of `eval` by its name is rejected, anywhere in the chunk. Code
  that passes `eval` on, as `(0, eval)('this')`, can't read the function.
- The function and all of its callers must be in one chunk, of format `es`. The
  build fails if a caller is in another chunk, as with a dynamic import or
  `preserveModules`, or if the bundle exports the function.
- An error names the chunk and a position in it, as `index.js:19:21`, rather
  than the module. An error in the function itself, such as a use of
  `arguments`, still names the module.
- A copy reads nearly every name into a constant first, since any of a chunk's
  declarations may run after the caller. Rolldown's own pass over the chunk
  removes a constant that it can.

## Keeping a function out of line

A minifier folds a function with one call into its caller, often as a function
expression that the caller creates each time it runs. Terser, SWC and oxc-minify
leave a function alone at a call that has a `/* @__NOINLINE__ */` comment. Mark
a function with `/* @noinline */`, `// @noinline` or `/** @noinline */`, and the
plugin writes that comment before each call of it in the bundle, as before
`assertReadable()` above. The users of an unminified bundle then get the
function out of line without changing their minifier's settings.

A marked function is a function declared in a module, exported or not. Its calls
are annotated wherever they are in its chunk, in other modules too, and in each
copy of an `@inline` function that calls it. The comment changes nothing about
what the code does.

- The plugin finds a call by the function's name. A call through another name,
  as `const alias = keep; alias()`, and `new keep()` get no comment. A call of a
  local that has the same name gets one, which does no harm.
- A call in another chunk gets no comment.
- If a chunk keeps a marked function and never calls it by its name, the build
  warns. The comment can't protect a function that only another chunk or the
  bundle's users call. A marked function that tree-shaking removes is not
  reported.
- A function can't be both `@inline` and `@noinline`. A `@noinline` function can
  forward to an `@inline` function: it gets the copy, and its own calls get the
  comment.

The repository's tests minify a bundle with Terser 5.51.4, SWC 1.16.32 and
oxc-minify 0.164.0, and check that each keeps the marked functions and folds
them without the mark. Rolldown keeps the comment from 1.6.0 on, when it
minifies the bundle itself too.

## What it rejects

The build fails with the module and the position of the unsafe use.

| What                 | Rejected when                                                                                                                                                                                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The marked function  | It's an arrow function, static, async or a generator, or has both marks. A parameter has a default, a pattern or `...`. It forwards to another marked function. With `@noinline`, it's a method or is declared inside a function. The mark is before an overload signature, rather than before the implementation after it.                      |
| Its body             | It uses `arguments`, `new.target` or `with`, calls itself, or uses `this` in a module function. A nested function's own `this` and `arguments` are fine. A tagged template would get a different template object in each copy.                                                                                                                   |
| A replaced parameter | The body assigns to it, even through a TypeScript assertion, declares it again, or uses it as `{ size }` or a JSX tag. A method name is used for anything but the method of a call.                                                                                                                                                              |
| An argument          | It isn't an identifier or a string literal, or in a chunk, another literal. Its name is declared with `let` or `var` in the module, names a parameter or occurs in the body. It's `arguments`, `await`, `eval` or `yield`, or a word that strict code reserves, such as `package`. A caller's own parameters are reordered, renamed or left out. |
| A caller             | It drops a return value. A class's name could capture a name in the copied function. A method calls a module function in a script or CommonJS file, where the function might run in sloppy mode.                                                                                                                                                 |
| Any other reference  | The function is passed as a value, exported in a separate statement or by its chunk, used as a JSX tag, or called outside a whole forwarding body. Its name is declared again. A private method is called from a static method or on a receiver other than `this`.                                                                               |

The plugin also rejects uses of `eval` in the scope of a marked declaration.
Evaluated code could still refer to the removed name. Passing `eval` as an
argument could turn an indirect call into a direct one. For an exported
function, the scope is its chunk, where only a call of `eval` by its name
counts.

To tell the plugin's failures from a build's others, look for an `InlineError`
among the errors of the error that the build throws. Rolldown adds the module's
`id` to it, and the line and column as `loc`. For an error in a chunk, `id` is
the chunk's file name:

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

| Option             | Default                                   | Meaning                                                                      |
| ------------------ | ----------------------------------------- | ---------------------------------------------------------------------------- |
| `include`          | `.js`, `.ts`, `.jsx`, `.tsx`, `.mjs`, ... | The modules that the plugin reads                                            |
| `exclude`          | What's in `node_modules`                  | The modules that it leaves alone, among the included                         |
| `checkInitialized` | `true`                                    | Whether a copy reads an argument that might be uninitialized into a constant |
| `checkReceiver`    | `true`                                    | Whether a copy of a private method checks that `this` is an instance         |

`include` and `exclude` each take a glob pattern, a regular expression, or an
array of them, as Rolldown's
[hook filters](https://rolldown.rs/apis/plugin-api/hook-filters) do. A regular
expression is tested against a module's id with forward slashes. The plugin
parses only the modules that contain `@inline` or `@noinline`, and only the
chunks that have a function with a mark to apply there.

With `checkInitialized: false`, a copy reads every argument where its body used
the parameter, as it reads a global. Rolldown's `inlineConst` can then put an
imported constant's value at each use, where it leaves a local constant in
place. The copy then differs from the call in three ways:

- If the name is still uninitialized at the call, as in an import cycle, the
  copy throws `ReferenceError` only when it reaches a use, or not at all.
- Each use reads the name again. Rolldown reads an import from a CommonJS module
  as a property of its exports, which can run a getter at each use.
- A binding that another module changes gives its value at the use.

An argument whose parameter the body doesn't use is still read into a constant.
Otherwise nothing would refer to the import, and TypeScript would drop it, with
the side effects of the module that it imports.

With `checkReceiver: false`, a copy runs for any `this`, as code written in a
public method would. A proxy of an instance then reaches the body, and fails
only where the body reads a private name, if it does. In exchange, no copy reads
the empty method, and the class doesn't get one. If the marked methods were the
class's only private members, an instance then has none. A base class's
constructor can then return an object that the class has already constructed,
and the class constructs it again, where it threw `TypeError`.

## Source maps

The plugin returns a source map for each module that it changes. A copy of a
function's body maps to the function's own lines, so that a stack trace or a
breakpoint in a caller leads to the code that you wrote. What replaces a
parameter maps to the parameter.

## Build time

The plugin costs next to nothing for a module that mentions neither mark, and
for a chunk without a marked function: Rolldown filters both out by their code,
without calling the plugin. A build of 200 such modules of 200 lines took 22.3
ms without the plugin and 22.5 ms with it.

For a module that it transforms, the plugin parses the code again, checks it,
and writes a source map, in JavaScript, one module at a time. That took about 5
times as long as parsing the module alone, at any size:

| Module                             | Parse   | The plugin |
| ---------------------------------- | ------- | ---------- |
| 1,000 lines, 10 marked functions   | 0.63 ms | 3.04 ms    |
| 10,000 lines, 100 marked functions | 6.38 ms | 35.1 ms    |

The time follows a module's size, and less its count of marked functions: of
5,000 lines, a module with 100 took 1.24 times as long as one with 1. So mark
functions in the few modules that need it. A build of 200 modules of 200 lines
that each mark two functions took 152 ms with the plugin, and 23.4 ms without
it, where the functions stay as they are.

A function whose mark is applied in the chunk, which is an exported `@inline`
function or any `@noinline` function, costs that for its module, and the same
again for the chunk: the plugin parses the whole chunk once, however many
functions it marks. The build above took 242 ms with `@noinline` in place of
`@inline`, and 23.7 ms without the plugin. Without a source map, the plugin
skips the chunk's mappings, which are about 40% of its time there.

These are medians of 32 or 36 rounds on an Apple M2 Pro with Node 26.15.0 and
rolldown 1.6.0, from `yarn bench` and `yarn bench:build` in the repository,
which run on [benk](https://github.com/snovader/benk).

## License

MIT
