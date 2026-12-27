# @chorale/score API reference

Import an entry as `@chorale/score/<entry>` in an ESM project. The packed archive ships declarations alongside the JavaScript. The types named below are available from the corresponding entry where used as interface parameters or return contracts.

## Structure

Runs in Node or the browser without a DOM. Written timing positions expressed as `Rational` use quarter notes. Offsets into ABC are JavaScript string indices.

- `prepareAbcWithMap(abc)` returns prepared text and a function that maps prepared offsets to the original source. `isNotationOffset(abc, offset)` identifies score-body positions.
- `createVoiceResolver(abc, toOriginalOffset?)` returns a function that identifies the voice at a prepared source offset. `collectVoiceContextFields(abc)` returns score and voice context. `stripAbcComment(line)` removes ABC comments.
- `buildScoreTiming(tune, { voiceIdFor }?)` returns written measure mapping and timed elements for an abcjs tune. `computeScoreMeasureMapping(tune, options?)` returns just the mapping. A pickup can be measure zero. Unsupported timing raises `UnsupportedScoreTimingError`.
- Use `createRational(num, den?)`, `fromNumber(value, maximumDenominator?)`, `addRational(a,b)`, `subRational(a,b)`, `compareRational(a,b)`, and `rationalToText(value)` for exact positions.

## Editing

Runs in Node or the browser without a DOM. Editing functions return new source text, which the caller can preview, validate, and persist.

- `getAbcCompletions(text, caret, voices?, explicit?)` returns a source range and candidate insertions, or `null`.
- `parseAbcHeaderMetadata(abc)` returns title, composer, key, meter, and tempo data. `updateAbcHeaderMetadata(abc, changes)` returns updated ABC.
- `validateKeySignature(value)`, `validateMeter(value)`, and `validateTempo(value)` return validation results for the requested header fields.
- `sliceMeasureRange(abc, startMeasure, endMeasure, voiceId?)` returns headers, selected ABC, and measure count. `insertMeasures(abc, target, position?, count?, content?)`, `deleteMeasures(abc, start, end)`, and `replaceMeasures(abc, start, end, content)` operate on inclusive written measure ranges. `position` is `before` or `after`. Addressing scores with compressed multi-measure rests raises `UnsupportedScoreTimingError` with code `compressed_multimeasure_rests`. Expand those rests before addressing a range.

## Engraving

ABC preparation is DOM-independent. SVG rendering and scanning require a document containing abcjs output.

- `renderEngravedScore(container, abc, renderOptions?, preparationOptions?)` prepares and engraves the ABC, then hides any temporary glyphs used to anchor tuplets. Set `preserveInlineTempo: true` in the preparation options when the engraved tune must retain authored tempo changes. `renderPlaybackScore(container, abc, options)` uses the same engraving path and also prepares audio and timing.
- `parseCompatibleAbc(abc, parseOnly?)` parses ABC while preserving extended tuplet ratios and applying the same converter compatibility rules used for engraving. Offsets stay aligned with the supplied ABC after the line-ending normalization abcjs uses.
- `findStaffBarlineMismatches(tune, tolerance?)` reports barline count and position differences across staves in the engraved systems. The default tolerance is two units in the SVG coordinate system.
- `prepareAbcForEngraving` and `hideSyntheticTupletRests` remain available for callers that prepare and render scores separately.
- `measureHighlightBounds(root, barIndex, elements)` returns SVG coordinates for a rendered measure fragment using the staff and barline geometry. Pass the elements for that bar fragment on one system.
- `scanScoreSystems(root, firstMeasureNumber?)` returns `ScannedScoreSystem[]` with measure ranges and bounds. `extractBBoxFromElement(element)` reads SVG geometry when available.
- `projectAnnotations(input)` projects annotations onto rendered measures. `packChordBadgeIntervals(badges)`, `requiredChordLaneCount(badges)`, `chordStaffSpacing()`, and `packAnnotationRailCards(cards, …)` support chord and annotation layouts. Their input and output records are in the entry's declarations.

## Playback

Score time is measured in seconds at the score's authored tempo, independently of the user's playback rate.

- `scoreTimeline(tune)` accepts an abcjs tune with initialized notation and returns `PlaybackTimeline` with `notes`, notation `events`, measure starts, and duration. Schedule the audio and visuals from the same timeline.
- `waterfallNotesFromNoteMap(tracks, secondsPerWhole)` converts resolved abcjs audio notes. `waterfallNotesFromSequence(buffer)` provides notes before synth priming.
- `initAbcjsSynth(synth, options)` and `configureAudioPlayback(tunes, …)` bind the synth to prepared ABC and notation. They need the same abcjs engine instance as the rendered tune.
- `secondsPerWholeNote(buffer, speed?)`, `readWaterfallPosition(buffer, context, …)`, `seekSynthExactly(controller, seconds, …)`, `synchronizeSynthSeekClock(…)`, `synchronizeSynthTimingTempo(…)`, and `rebindSynthTimingTarget(…)` adapt the abcjs clock to a host transport.

## Waterfall

- `new WaterfallCanvasRenderer(notes)` takes timed `WaterfallNote` records with ID, MIDI pitch, voice, onset seconds, and duration seconds. `render(ctx, scoreTime, bounds, theme)` draws into a supplied 2D context. `theme` is `warm` or `dark`.
- `pianoKeys(notes)`, `isBlackKey(pitch)`, and `pitchLabel(pitch)` describe the keyboard. `indexNoteWindow(notes)` and `visibleNotes(index, time, lookAhead?)` select visible events. `noteGeometry(note, time, keyboardY, lookAhead?)` computes positions. `waterfallVideoBounds(width, height)` provides default video framing.

## MusicXML

The high-level conversion functions require DOM parsing and serialization. The application supplies the bytes or text and decides how to save the result.

- `exportToMusicXml({ abcSource, fallbackTitle? })` returns normalized MusicXML 4.0 text. Invalid or empty exports raise `ScoreExportError`.
- `extractMusicXml(fileOrBuffer, limits?)` accepts a `File`, `ArrayBuffer`, or XML string. Byte input can be plain MusicXML or compressed MXL. It returns the score document as text. The optional `maxXmlBytes` and `maxContainerBytes` limits apply to decoded UTF-8 bytes, including streamed MXL entries.
- `parseMusicXmlForImport(xml)` returns `{ abc, warnings }`. Preserve the warnings when presenting the resulting draft.
- `normalizeMusicXml(xml)` applies Chorale's meter, pickup, split-repeat, and multistaff duration normalization.

## Print

- `generateScorePdfHtml({ abcSource, fallbackTitle?, composer?, scoreInfo?, annotations? })` returns self-contained HTML with inline SVG and page styles. It requires a browser DOM and raises `ScorePdfExportError` if engraving fails.
- `scoreInfo` can supply display metadata. `Annotation` is a measure range with an ID, label, and body, plus a kind. Chord annotations also carry a position with a rational whole-note offset and a chord symbol.
- `printScoreHtml(html)` asks the browser to print the generated HTML. The boolean reports whether the dialog was initiated. A desktop or headless host can send the same HTML to its PDF printer.

## Video

- `new ScoreVideoTimeline(config, systems?, noteEvents?)` maps elapsed seconds to `ScoreVideoFrameState`. Configure intro, score, and outro durations in seconds. For sheet video, give it the rendered system bounds and the notation events positioned against them.
- `new ScoreVideoRenderer({ width, height, aspectRatio, theme, metadata, visualization?, waterfallNotes? })` creates a 2D frame renderer. Call `renderFrame(ctx, frame, systems?)` with the frame state and the prepared raster or SVG images for sheet systems. Waterfall frames read `waterfallNotes`.
- A host drives frames using its audio clock or an encoder frame schedule, then encodes or records canvas frames and audio.

## Static browser entry

`@chorale/score/browser` supplies the combined browser-facing APIs used by Chorale Online. It exposes score structure and source mapping for browser editors, plus metadata parsing, validation, and updates. It bundles conversion dependencies and uses the host's `globalThis.ABCJS`. Load abcjs before importing it. Serve `dist/browser-LICENSE.txt` with the browser asset.
