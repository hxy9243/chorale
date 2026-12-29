# @chorale/score

The shared score library for Chorale and Chorale Online. Its ESM entry points are `/structure`, `/editing`, `/engraving`, `/playback`, `/waterfall`, `/musicxml`, `/print`, and `/video`. The package includes TypeScript declarations. See the [shared score specification](https://github.com/hxy9243/chorale/blob/main/spec/shared-score-library.md) for the runtime requirements of each entry.

From the Chorale checkout, run `npm pack --workspace @chorale/score` to build the release tarball. For static clients that already load abcjs, `/browser` supplies a self-contained ESM module that uses the host's `globalThis.ABCJS`. Serve the accompanying `dist/browser-LICENSE.txt` with it.

## Libraries

| Entry | Use it for |
| --- | --- |
| [`structure`](API.md#structure) | Source offsets, voices, rational timing, and written measure numbers. |
| [`editing`](API.md#editing) | ABC completions, header changes, and measure edits. |
| [`engraving`](API.md#engraving) | Preparing ABC for notation, reading SVG system geometry, and placing score annotations. |
| [`playback`](API.md#playback) | Building score-time notes and events and adapting the abcjs synth clock. |
| [`waterfall`](API.md#waterfall) | Laying out the piano keyboard and rendering notes against the playhead. |
| [`musicxml`](API.md#musicxml) | ABC and MusicXML interchange, including compressed MXL imports. |
| [`print`](API.md#print) | Annotated print layout and a browser print dialog. |
| [`video`](API.md#video) | Sheet and waterfall frame composition for a host recorder or encoder. |

Run `npm run test:libraries` from the Chorale root to build the package and run the unit tests against its public imports.
