# Code and design guidelines

These repository guidelines apply when designing, implementing, reviewing, and
refactoring code. Use judgment about tradeoffs; existing code is evidence of
intent, not a requirement to preserve every detail.

## Responsibilities and architecture

- Give each function, class, and module a clear scope of responsibility. For
  example, `index.ts` is the Rolldown plugin and its options, `inline.ts` finds
  a module's marked functions, expands each into its callers and checks what's
  left, `marks.ts` reads the marker comments and carries a mark into the chunk,
  `chunk.ts` applies the marks that a chunk's functions carry, `declarations.ts`
  groups the functions and methods that can call one another, `shadows.ts` finds
  where a chunk declares a marked function's name again, `syntax.ts` walks the
  tree and says what an identifier is where it stands, `specialization.ts`
  copies a function's body for one caller's arguments, and `source-map.ts`
  applies the edits and maps the result.
- Search for existing implementations and related abstractions before adding
  code. Always consider reusability and where behavior belongs. Keep a helper
  local when its responsibility is local; share it when it has a coherent role
  across callers.
- Use classes for encapsulated state, identity, lifecycle, or meaningful
  behavior. Use functions for stateless operations. Caches can own mutable state
  when that is part of their purpose.
- Introduce interfaces at meaningful boundaries or useful substitution points.
  Inject dependencies directly through constructors or callbacks. A hypothetical
  future implementation alone needs stronger justification.
- A stable domain-facing API can justify a thin delegating wrapper, provided its
  purpose is clear. Do not remove such a wrapper merely because it delegates.
- Respect package exports. Keep dependencies consistent with the responsibility
  of the package and consider their runtime costs.

## Functions and readability

- Prefer small, focused functions with intentional names. A single caller does
  not prevent extraction: naming a meaningful operation or clarifying its scope
  is sufficient. Avoid arbitrary function-length limits.
- Use whitespace deliberately to separate logical sections within a function,
  such as preparation, computation, side effects, and the result. Keep closely
  related statements together.
- Avoid chained calls with large inline function bodies. Extract substantial
  callbacks into named functions or methods so the overall operation stays easy
  to follow.
- Review adjacent multiline calls and deeply nested expressions for readability.
  Use blank lines between distinct steps and meaningful intermediate variables
  where they clarify the sequence. Preserve efficient execution when
  restructuring expressions; readability does not require extra copies or
  traversals.
- Use domain terminology consistently. Comments should explain non-obvious
  constraints, algorithms, units, external behavior, or implementation
  tradeoffs. Document public contracts where callers need that information.

## Idioms

The shared lint configuration allows each of these, so that the code says what
it means rather than what a rule asks for. The linter doesn't choose between
them: the author does.

- Check a nullable string, number or boolean by its truthiness, as `if (value)`,
  rather than by `!== undefined` or `=== true`. Do so only where '' and 0 are to
  be treated as missing too, or can't occur. Otherwise compare.
- Check for a missing value with `== null` or `!= null`, which match both null
  and undefined. Compare strictly only where the two mean different things.
- Write a default for a nullable value as `a ?? b`. Use `a || b` only where ''
  or 0 is meant to be replaced too, and then say so.
- Sort or reverse a copy that the function owns in place, with `.sort()` or
  `.reverse()`. `toSorted()` and `toReversed()` are for an array that's someone
  else's.
- Give a regular expression a `u` flag only where the pattern needs one: to
  match by code point beyond the Basic Multilingual Plane, or for `\p{…}`.
- Index an array where the index is known to be in range, as
  `lines[lines.length - 1]`. Use `.at()` where it may not be, and handle the
  undefined.
- Fix what the linter reports rather than suppressing it. Where the rewrite that
  a rule asks for reads worse, keep the code, with a disable directive that
  gives the reason. A directive that no longer suppresses anything is itself an
  error.

## Encapsulation and API design

- Prefer private fields and method-style accessors, especially when access
  performs computation, validation, caching, or other logic. This preference can
  evolve when language features offer a compelling improvement.
- Use `readonly` on class fields that aren't reassigned, and in the types of
  exported constants, which importers share. Leave it off interface and type
  members, parameters, return types, and a class field's type:
  `snovader/no-readonly-types` reports it there. A readonly array spreads to
  every function that the value is passed to, and a member's modifier enforces
  nothing when a value is assigned. Take a library's readonly type by reference,
  or copy the value at the boundary.
- Make construction and conversion intentional, using named factories or
  conversion methods where they clarify semantics.
- Make call sites understandable. Use options objects for related configuration.
- Use types to express contracts, including identifiers, units, and supported
  representations where useful. Follow the existing explicit return types and
  type-only imports at API boundaries.
- Decide failure behavior explicitly for each API. Consider possible inputs, who
  calls it, and how its output will be consumed before choosing exceptions,
  missing values, non-finite results, or fallbacks. Document and test that
  choice.
- Validate external data at appropriate boundaries and establish internal
  invariants deliberately. Avoid silently replacing invalid results with
  plausible values unless that is the intended contract.
- Don't recheck at runtime what documented usage or the types already guarantee.
  Enforce correctness at the boundary that owns it, such as the API's contract.

## The transformation

- The plugin inlines only what its user annotates, and only whole forwarding
  functions: a caller whose body is one call of the annotated function, which
  passes its own parameters unchanged, then identifiers or string literals that
  name methods. It doesn't choose what to inline, substitute arbitrary
  expressions, or inline part of a body. The restriction is what makes the
  result predictable and checkable, so widening it needs strong justification.
- A mark is applied in one of two places. `inline()`, in the `transform` hook,
  expands a function that isn't exported and a private method, in the module's
  source, before Rolldown strips types and inlines constants. `inlineChunk()`,
  in `renderChunk`, expands an exported `@inline` function and annotates the
  calls of a `@noinline` function, in the chunk. There Rolldown has resolved
  every way of importing a function to one name in one scope, so the plugin
  resolves no import, reads no other module and keeps no state between modules,
  and a body's references to its own module are valid in every caller. The price
  is that a function and its callers must share a chunk of format `es`, and that
  errors name the chunk.
- A mark reaches the chunk as a carrier: a directive that `inline()` puts in the
  function's body, as `"inline-functions:noinline";`. Rolldown drops a module's
  comments, and may rename a function, while a directive stays in its function,
  and is tree-shaken with it. `inlineChunk()` removes every carrier that it
  finds, and fails on one in a function that's no longer a declaration, so that
  none is left in a bundle.
- A function with a carrier can also be a caller, whose whole body a copy
  replaces: a `@noinline` function that forwards to an `@inline` one. The edit
  that puts the carrier in the body, or in a chunk takes it out, would overlap
  the copy, so `Module.carriers` holds it until `expand()` has taken the
  callers'. In a module, the copy then starts with the carrier.
- The chunk is Rolldown's output, not the source. A caller's constant argument
  is already its value, so `inlineChunk()` accepts a literal argument, which
  `literalText()` puts in parentheses where the use would take it apart. A class
  is `var Name = class { … }`, which `scopes()` takes for one only in a chunk,
  and which `moduleBindings()` doesn't take for reassignable there. Before
  relying on another shape of Rolldown's output, test it on the oldest rolldown
  of the peer range.
- A chunk also has code that the plugin's user didn't write, and can't change. A
  check that covers a module there covers every module and package of the
  bundle, so two of them are narrower in a chunk. Only a call of `eval` by its
  name fails the build, since `eval` under another name runs its code as a
  script, which can't name a module's function. And a name within the reach of a
  local of the same name is the local's: `shadowedRanges()`, of `shadows.ts`,
  finds where a chunk declares a name again. A range is never wider than the
  local's scope, and a declaration that it doesn't know gets none, so that a
  reference to the marked function is never taken for a local's. A caller whose
  one call is of its own parameter, or of its class, by that name is no caller:
  `expand()` leaves it alone.
- A comment is a mark only if it says nothing else, as a line, a block or a doc
  comment. A doc comment before a type is left alone, where another comment
  fails the build: TypeDoc has an `@inline` tag for types.
- `@noinline` writes `/* @__NOINLINE__ */` before each call of the function by
  its name. The comment changes nothing that runs, so the plugin doesn't resolve
  which function a name means there: a call of a local with the same name gets
  it too. That's the one place where the plugin is free to over-approximate. SWC
  takes a comment after another statement on its line for that statement's, so
  such a call is put in parentheses; Rolldown writes each statement on its own
  line. `test/minifiers.test.ts` holds what the minifiers honor.
- The comment is written in `renderChunk`, not in `transform`: before 1.6.0,
  Rolldown dropped the comment from a module, and its default pass over a chunk
  dropped it there too.
- If the plugin can't safely do what an annotation asks for, the build fails,
  with an error that names the function or parameter and what was expected. It
  never leaves an annotated function in place silently, and never emits code
  whose behavior differs from the source's.
- A scope's `callers`, of `declarations.ts`, are the functions whose bodies a
  copy can replace: for a marked function, the module's functions and the
  methods of its classes, since the function reads no `this`; for a marked
  private method, the class's instance methods, accessors and constructor, which
  read the same `this`. Before adding a kind of caller, find what a body would
  read differently there. A static method's `this` is the class, and a script's
  function isn't strict as a class's body is, so neither is a caller.
- The function that `@inline` marks, and every reference to it, is gone from the
  output. A reference that wasn't expanded is an error, since a private name
  would no longer parse, and an ordinary one could resolve to a global.
- In a module, an empty statement or class element stays where the function was,
  so that what's around it parses as it did. In a chunk, Rolldown has ended each
  statement, and the function's lines go with it. A class with a marked private
  method also gets one empty private method there, `#inlineBrand`. Each copy
  reads it from `this` first, as the call read the method, which throws for a
  receiver that isn't an instance. It also keeps a private member on each
  instance, which a class needs to throw when a base constructor returns an
  object that it has already constructed. A private read in the copied body
  wouldn't do in its place: Rolldown drops a call annotated as pure, and could
  take a private method for pure. The option `checkReceiver: false` leaves out
  both, as the README documents.
- The plugin doesn't resolve scopes, but for a marked function's name in a
  chunk, as above. `roleOf()`, of `syntax.ts`, says what an identifier is from
  where it stands: a name, as a property's, which refers to nothing, a read,
  which is safe to replace, or anything else. A declaration, an assignment's
  target and a position that it doesn't list are all "anything else", and are
  rejected, so a kind of node that the plugin hasn't met fails the build rather
  than passing as safe. Add a position to `READS` only when an identifier there
  is read and nothing more.
- `walkValues()` gives an expression in parentheses or under a TypeScript
  assertion the position of its wrapper, so that `(a as T) = 1` is a write of
  `a`. A visitor never sees the wrapper itself.
- A copy of a body reads a caller's argument where the body used the parameter,
  and runs with the caller's `arguments`, and for a function, its `this`. Each
  difference from a call is either rejected or documented in the README: when
  adding to what's accepted, find what the copy does differently first.
- A name that might be uninitialized when a caller runs is the exception: the
  copy reads it into a constant first, as the call read it. `moduleBindings()`,
  of `declarations.ts`, lists the declarations that are known to be ready, a
  function and a leading literal constant, and takes every other for
  uninitialized, so that a kind of declaration that the plugin hasn't met is
  read at the call. A name that the module doesn't declare isn't, which the
  README documents. A statement that only reads the name wouldn't do: Rolldown
  drops it, and the bundle loses the check. The option `checkInitialized: false`
  leaves the constants out, with the differences that the README lists, but
  keeps one for a parameter that the body doesn't use, so that TypeScript
  doesn't drop the import.
- `inline()` returns the code with a source map that `source-map.ts` builds from
  the pieces of the result, each with the offset that it's from, rather than
  through a magic string, which maps inserted text to where it was inserted. A
  copied body maps to the function that it's a copy of.
- The plugin parses a module itself, with `parseSync` of `rolldown/utils`, since
  the AST that Rolldown passes to the transform hook has no comments. It reads
  TypeScript's syntax before Rolldown strips it, as a function's `void` return
  type says that a caller may call it as a statement.

## Refactoring and language evolution

- Before undertaking a broader refactor discovered during a task, propose it to
  the user. Show concrete evidence of the problem, the proposed design, affected
  scope, benefits, and costs. Wait for a decision before implementing that
  broader change. Routine local structuring within the agreed task can proceed.
- Consider current language and platform capabilities. A built-in may replace
  custom code or a dependency when supported by the project's target runtimes
  and compatible with the required behavior. Preserve the intent of the design
  while evaluating better ways to express it.

## Tests

- Test what a caller can observe: the code that a module is transformed to, the
  error that an unsafe use raises, and what a built bundle does when it runs. Do
  not assert private state or which code path ran.
- Write tests with hypotes, which has Vitest's `describe`, `it` and `expect` on
  Node's test runner. Compare objects and arrays with `toStrictEqual`.
- Import the plugin by the name that the package exports it under,
  `rolldown-plugin-inline-functions`, which `yarn test:dist` runs on the bundle,
  as `test/rolldown.test.ts` does for builds of `test/fixtures/`. Import what
  the package doesn't export by its private path, as `test/inline.test.ts`
  imports `#source/inline`.
- For each kind of use that the plugin rejects, test that it raises its error,
  in `test/rejection.test.ts`, or in `test/chunk.test.ts` for a chunk's. A use
  that it accepts wrongly changes what a build does without a word, so a
  rejection is as much a part of the contract as an expansion.
- Prefer a test that runs the transformed code and compares what it does with
  the source's, over one that only reads the transformed text.
  `expectSameBehavior()`, of `test/modules.ts`, runs the same calls on a module
  before and after the transformation, and compares their results, their errors
  and the module's `log` of side effects. The property test of
  `test/behavior.test.ts` does so for generated bodies: add what the plugin
  newly accepts to its expressions, and check that the test fails against code
  that loses the property.
- `test/chunk.test.ts` gives `inlineChunk()` a chunk as Rolldown writes one,
  with the carriers in place. `expectSameChunkBehavior()` runs such a chunk
  before and after, since a carrier does nothing when it runs. The builds of
  `test/fixtures/cross-module/`, in `test/rolldown.test.ts`, check each way of
  importing a marked function.
- `test/minifiers.test.ts` minifies a bundle with Terser, SWC and oxc-minify,
  which are installed for that test alone. It checks that each folds a function
  with one call without the mark, and keeps it with the mark, so it fails when a
  minifier stops honoring the comment as well as when the plugin stops writing
  it.
- `test/source-map.test.ts` looks positions of the transformed code up in the
  map, with Node's `SourceMap`.
- `test/package.test.ts` packs the package with `@snovader/pack`, installs the
  tarball in a temporary project with npm, and builds the README's quick start
  there, from the README's own samples, so that the README and the published
  package are tested together. It needs the network, and is skipped on Windows,
  where `@snovader/pack` can't start npm. `yarn test` packs in the test, which
  builds `dist/`. `yarn test:dist` packs first, into `packed/`, and names it
  with `SNOVADER_PACKED`, by a path from the repository's root, since Yarn's
  shell has no `$PWD` on Windows, so that the test takes that tarball, and
  doesn't rebuild `dist/` under the tests that run on it.
- Use meaningful test names and keep grouping shallow. Add `describe` blocks
  when they organize related behavior, rather than repeating the file's
  identity.

## Benchmarks

- `yarn bench` and `yarn bench:build` measure the plugin's cost in a build, on
  benk. They aren't tests, and CI doesn't run them: run them after changing how
  the plugin walks a module, or what it does for each marked function.
- `benchmarks/transform.ts` times `inline()` on generated modules, beside
  rolldown's parse of the same module, which is the least that a transformation
  costs. Its last group holds the module's size and varies its marked functions:
  the plugin's time has to follow the size, not their product. It did follow the
  product while each function's references were found in a walk of its own,
  which `referencesIn()` now does once for a scope.
- `benchmarks/build.ts` times whole builds with and without the plugin, since
  Rolldown applies the hooks' filters, and a module without a mark, or a chunk
  without a carrier, has to cost nothing. `test/rolldown.test.ts` checks that
  part without timing it: the hooks aren't called for such a module or chunk.
- `inlineChunk()` parses the whole chunk, which is most of its time, so it does
  the rest only for the marked functions: it finds references to them alone,
  reads the chunk's bindings only for a copy, and writes mappings only for a
  build with a source map. A scope's callers are every function and method of a
  chunk, so `forwardsIn()` finds those that forward in one pass, by the name
  that each calls, rather than in one pass for each marked function.
- A walk visits every node of a module, so keep allocations out of `walk()`, and
  walk a module a fixed number of times, whatever it marks.
- The README's "Build time" gives numbers from these scripts, with their machine
  and versions. Measure again before changing them.

## Package and runtime

- The package supports the versions of Node that `engines` names. Use a built-in
  only when every one of them has it. `engines` starts at 24.13.1, the oldest
  version that hypotes runs on, so that CI tests the oldest version it names.
- Node runs the TypeScript source as it is, by stripping its types, so use only
  erasable syntax, and import relative modules with their `.ts` extensions.
- The tests run with
  `node --no-strip-types --import @snovader/node-hooks/register`, whose hook
  strips the types with oxc, and with `--enable-source-maps`, so that a stack
  trace points at the TypeScript lines. Import a module in a parent directory by
  a private path of package.json's `imports`, as `#source/inline`, rather than
  by `../`, and the entry point by its name, `rolldown-plugin-inline-functions`.
  oxlint checks each of these.
- Name TypeScript and JavaScript files and their folders in kebab-case, whatever
  they export. oxlint checks the files' names.
- `yarn build` bundles the entry point into `dist/` with rolldown, and tsc
  writes the declarations, through `tsconfig.dist.json`, which lists the dist
  preset of `@snovader/tsconfig` last, as a preset after it would set `noEmit`
  again. In this repository, the package's export names the source, or the
  bundle with the `inline-functions-dist` condition, which `yarn test:dist` runs
  the tests on; the published package's, in `publishConfig`, names the bundle.
- The package's name is `rolldown-plugin-inline-functions`, after Rolldown's
  convention for its plugins. `rolldown-plugin-inline` is another author's
  package, which imports files as strings. The plugin's function is
  `inlineFunctions()`, and its name in a build is `inline-functions`.
- The peer range of rolldown starts at 1.6.0, the oldest version that the tests
  pass on: the first that keeps a `@__NOINLINE__` comment in a chunk, and that
  filters `renderChunk` by a chunk's code. CI's `Test (oldest rolldown)`
  installs the range's first version and runs the tests on it, so raise the
  range in the same change as a use of something newer. The repository itself
  installs the latest. Rolldown words a bundle's comments differently between
  versions, so `test/package.test.ts` compares the README's bundle without them.
- rolldown is the package's one dependency, and a peer, since the plugin runs in
  its user's build: it takes the parser, the visitor and the magic string from
  rolldown, rather than from `oxc-parser` and `magic-string`. Adding a
  dependency needs strong justification.

## Documentation

- `README.md` is for the package's users, and is published with it. It says what
  the plugin does and when to use it, how to start, which functions it inlines,
  and what it rejects. This file is for those who change the package. Keep each
  fact in one of them.
- Lead with the common case. Give steps in the order that a reader takes them.
  Name the file that a sample goes in, and show a build's output where it tells
  the reader that the step worked.
- Say why, not only what. Don't retell the source: describe what a user writes
  and what the build emits.
- Write short sentences, one idea in each. Use numbered steps for a procedure,
  and a table for what a reader looks up. Leave out emoji, praise of the
  package, and sections that say nothing a reader needs.
- State only what was checked. Run every sample and command before committing
  it, on the built package. `test/package.test.ts` does so for the quick start:
  it takes the first two `ts` samples as the configuration and the module, and
  the first `js` sample as the bundle that they build, so keep them in that
  order. Say in the pull request what was run, and what wasn't.
- A change to what the plugin accepts, rejects or exports changes the README in
  the same change.
- Don't add other documentation files, such as a changelog or a contributing
  guide, unless asked to.
- oxfmt wraps Markdown's prose at 80 columns and aligns its tables, but leaves
  fenced code as it's written, so format a sample in a fence by hand, as oxfmt
  formats the code's own files.

## Formatting

- Follow the formatter and compiler configurations. oxfmt sets four-space
  indentation, single quotes, semicolons, no trailing commas, and contextual
  line widths. Markdown wraps its prose at 80 columns, and indents a list's
  content by two spaces. Intentional whitespace and readable structure still
  require judgment after automatic formatting.
- The configurations extend the shared ones of `@snovader/tsconfig` and
  `@snovader/oxc-config`, from the repository `snovader/tooling`. This
  repository's own files keep only what's particular to it: the paths that the
  tools ignore, the name that the package imports itself by, and in
  `oxlint.config.ts`, the shared rules for tests on hypotes, and the imports
  that it restricts, of parent directories and of the entry point by its private
  path. Each has its comment. Change a setting that suits any project in the
  shared package instead.
- `@snovader/oxc-config` loads only on Node 26 or later, so the format and lint
  checks need Node 26, while the tests run on each version that `engines` names.

## Repository commands

- Run the checks from the repository's root: `yarn format:check`,
  `yarn lint:check`, `yarn typecheck`, `yarn test`, and `yarn test:dist`, which
  packs the package and runs the tests on the bundle. `yarn check-tarball`
  checks a tarball of `packed/` on its own. `.github/workflows/ci.yml` runs the
  same checks in CI.
- `yarn typecheck` checks the types with `tsrs --fast`, a Rust port of
  TypeScript 7 in beta, and oxlint runs its type-aware rules through tsrs's
  `tsrs-lint`. Its docs say that `--fast` can add or remove diagnostics in a few
  cases of check order and recursive types. `yarn build` stays on tsc, which
  writes the declarations that the package publishes.
- Yarn installs a version of a package only a day after it's published.
  `.yarnrc.yml` exempts `hypotes` and `@snovader/*`, the owner's own packages,
  with `npmPreapprovedPackages`, so that a new version of one installs on the
  day it's published.

### Releasing

- A release on GitHub publishes the package. Set `version` in `package.json` in
  a pull request, then publish a release whose tag names it, as `v1.2.3`.
  `.github/workflows/release.yml` checks that the tag names the version, runs
  `ci.yml` on the tag, and publishes with `yarn npm publish`, through npm's
  trusted publishing, with provenance. The job runs in the `npm` environment,
  which waits for the owner's approval. A release marked as a pre-release goes
  under npm's `next` tag, and others under `latest`. The repository's rules keep
  `v*` tags from being moved or deleted, so a release that went wrong takes a
  new version.
- Pack and publish only with Yarn, which replaces the exports and the bin with
  those of `publishConfig`. npm keeps the source's, which the package leaves
  out, so `prepack` fails under any other package manager, through the
  `require-yarn` command of `@snovader/pack`.
