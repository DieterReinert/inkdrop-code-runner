# Generated controller checks

Run [the suite](../test/generated.test.mjs) with the development dependencies installed.
It imports the source modules directly. No build, Inkdrop profile, worker or child runner is needed.

```powershell
npm run test:generated
$env:EXTENDED = '1'
node --test test/generated.test.mjs
Remove-Item Env:EXTENDED
```

| fast-check cases | Default | `EXTENDED=1` |
| --- | ---: | ---: |
| Normalization, output and cache properties | 1,000 | 50,000 |
| Metamorphic comparisons | 250 | 10,000 |
| Controller sequences of 4–100 commands | 100 | 5,000 |

Each row counts generated inputs, not assertions, transformed copies or cleanup. The two deterministic explorations below run in both modes.

`npm test` also runs the [React preview model](../test/ui.test.mjs) for 50 sequences, or 500 with `EXTENDED=1`. Each has 12–64 actions. The oracle uses five independent binary coordinates (note, language, source, line, title) rather than the plugin's cache key. It predicts visible text, disabled state and transport allocations through Run, ready, log, completion, cancellation, stale callbacks, timeout, edits, preference changes, rerenders, remounts and plugin reloads. Timers and ports are doubles. To replay, use `node --test --test-name-pattern='^preview model:' test/ui.test.mjs` with the same environment variables below.

## What the tests compare

- **Properties.** Check the language aliases and unsupported names, and the timeout floor, integer ceiling and invalid-input default. For each Unicode stream the oracle finds the first prefix over 200 events or 65,536 UTF-16 units. It checks the emitted messages, metadata, `.full` at every step, an intact final code point and exactly one truncation notice on overflow. Inputs concentrate near both limits. Cache checks change the note, line, title, language and exact source independently, including `Aa`/`BB` collisions in the old hash. A unique nested Markdown block must recover the explicit key; ambiguous matches and missing notes must not populate the cache.
- **Metamorphic comparisons.** Change case and whitespace, normalize a deadline twice, split text at a code-point boundary below the event cap, and append more data after truncation. Compare a real run with a second run that also preloads Python and receives duplicate readiness and wrong-request messages. The observed output and settlement must agree.
- **State machine.** A separate model predicts admission, ownership, dispatch and retirement by allocation order. It reserves Python during startup, shares preloads, retains a warm runtime after a result or execution error, and admits four independent JS runs without queuing. A stopped activation stays stopped; `activate` constructs a new controller. Each draw selects an enabled action from the model, including calls on retired ports and obsolete handles. There are no discarded commands. Each step compares all run and preload outcomes, output order, sent code, request-ID uniqueness per port, close counts and live deadlines. Every trace ends with checked disposal.

The transport double closes synchronously for Python and returns a resolved promise for JS. The test clock records the 30,000 ms startup and per-run execution deadlines and can deliver a cleared callback deliberately. Terminal actions must remove their timers synchronously. A turn through `setImmediate` lets promise handlers drain before comparing observations. This checks callback ordering, not real elapsed time or process cleanup.

## Bounded interleavings

1. Deliver every permutation of result, execution error, cancellation, timeout and disposal in one turn. Repeat with transport failure as a sixth contender. For **each** language that is 120 + 720 orders. Deliver late output after each contender and check the first outcome, closed transport and empty timer set.
2. Explore up to two JS/Python requests in either order, allowing one output per owner, startup and execution failures, cancellation, wrong IDs and disposal. Breadth-first search expands each distinct model state once. The key includes port lifecycles, owners, dispatch history, outputs, settlements and disposal, but not the order of independent steps. Replay every outgoing edge from a fresh controller, even when the destination was seen. This bounds the search; it does not exhaust arbitrary histories or OS schedules.

With seed `334462` on Node 22.18.0 the extended run executed **245,597 generated commands**, with a longest trace of 100. The bounded search visited **1,774 states** and replayed **2,891 edges**, including 870 merged paths excluding self-loops.

## Three-way races

`EXTENDED=1` adds 47 fixed controller traces and 20 React scenarios. These use the production controller and mounted components with controllable transports, separate from the installed desktop matrix. Counts below refer to the full product of the specified levels, excluding cancellation of a nonexistent second handle.

| Interaction | Levels | Cases |
| --- | --- | ---: |
| Python startup × simultaneous requests × Cancel | cold / preloading / ready; one / two; owner / refused / neither | 15 |
| Disposal × initialization × pending work | with / without immediate activation; before / after readiness; preload only / Python / both languages | 12 |
| Deadline × replacement × late callback | startup / execution; before ready / running / complete; old handle / old transport | 12 |
| Concurrent blocks × cancellation × failure | three JS / two JS and Python; cancel / finish first; second crashes before / after ready | 8 |
| Navigation × late event × cache | switch / round trip; log / error / result; on / off | 12 |
| Restoration × edit × render | cache on / off; same / changed code with a colliding old hash; rerender / remount | 8 |

With preservation off, an autosave rerender of the same mounted block keeps its output. Switching notes or remounting it cannot restore that output. The desktop regression involved a missing Python archive: the error appeared 62 ms after measurement started, then vanished at 78 ms on the first save. The React regression checks that a new source element for the same block no longer clears that error. The desktop fixture also waits for the editor to finish saving before checking the diagnostic.

## Reproduce a failure

The default seed is `334462` (`0x51a7e`). fast-check shrinks the inputs, including the array of command selectors. A failing replay reports the concrete command prefix. Use the reported seed and path with the same dependency versions and mode. Filter to the failing property because paths are specific to its generator. For example, in PowerShell:

```powershell
$env:FC_SEED = '334462'  # replace with the reported seed
$env:FC_PATH = '0'       # replace with the reported path, including shrink steps
node --test --test-name-pattern='^state machine:' test/generated.test.mjs
Remove-Item Env:FC_SEED, Env:FC_PATH
```

The other generated test prefixes are `^properties:` and `^metamorphic:`. Omit `FC_PATH` to run the full sample with a chosen seed.
