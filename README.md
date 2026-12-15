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

> The package isn't published yet. Source maps, and options to choose the files
> that the plugin reads, are still to come.

## Quick start

Install it, beside rolldown 1.5 or later:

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

The plugin rewrites the module to this, before Rolldown strips its types:

```ts
const DOUBLE = 2;
const TRIPLE = 3;

export function doubled(value: number): number {
    return value * DOUBLE;
}

export function tripled(value: number): number {
    return value * TRIPLE;
}
```

## What it inlines

A marked function is a function declared in a module and not exported, or a
private instance method, as `#read()`. It is synchronous, and its parameters are
plain names.

Each of its callers is a function of the same module, or a method of the same
class, whose body is one call of it:

- The caller passes its own parameters first, unchanged and in order.
- After them, it passes identifiers, such as a constant, a function or a
  constructor. Each replaces the parameter where the marked function reads it.
- A string literal names a method instead. Where the marked function calls
  `view[method](position)`, a caller that passes `'getInt8'` gets
  `view.getInt8(position)`.
- The caller returns the call. It may call a marked function whose return type
  is `void` as a statement.

## What it rejects

The build fails, rather than leave a marked function as it is, when:

- `@inline` marks anything but a local function or a private instance method.
- The marked function is async, a generator, or has a parameter that isn't a
  plain name.
- A caller passes fewer or more arguments than the marked function has
  parameters, passes its own parameters reordered or renamed, or passes an
  expression other than an identifier or a string literal.
- An identifier that a caller passes is a name that the marked function's body
  already uses.
- The marked function assigns to a parameter that a caller replaces, or uses it
  where the plugin can't tell that it's read.
- A method name isn't an identifier, or the parameter that it replaces is used
  for anything but the method of a call.
- The marked function is referred to anywhere else, such as in a body with other
  statements, or as a value.

## License

MIT
