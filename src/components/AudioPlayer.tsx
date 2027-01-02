import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import abcjs from 'abcjs';
import { createPortal } from 'react-dom';
import type { StaffSoundTarget } from './StaffInstruments';
import { describeMixerStaves, staffListeningMix, type MixerStaff } from '../music/staffInstruments';
import { Play, Pause, Square, Volume2, VolumeX, Music2 } from 'lucide-react';

import { VoicesPanel } from './VoicesPanel';
import { describeMixerVoices, mixVoiceSequence, readVoiceMix, writeVoiceMix, type VoiceMixSettings } from '../music/voiceMixer';
import type { ScoreAnchor } from '../types/document';
import { formatAnchorLabel } from '../utils/anchor';
import type { PlaybackPosition } from '../utils/repeatPlayback';
import type { PlaybackSourceRanges } from '../music/abcPresentation';
import { initAbcjsSynth } from '../utils/abcAudio';
import { isFirstMeasurePickup } from '../music/scoreSnapshot';
import { computeScoreMeasureMapping } from '../../shared/score-timing.mjs';
import { collectPreparedMeasureOccurrences, selectMeasureWithRepeats } from '../utils/repeatPlayback';
import { readWaterfallPosition, rebindSynthTimingTarget, secondsPerWholeNote, seekSynthExactly, synchronizeSynthTimingTempo, waterfallNotesFromNoteMap, waterfallNotesFromSequence } from '../music/waterfallPlayback';
import type { SynthSequenceNote, WaterfallPlayback } from '../music/waterfallPlayback';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const PLAYBACK_CURSOR_SELECTOR = '.abcjs-playback-cursor';

const isFiniteNumber = (value: unknown): value is number => (
  typeof value === 'number' && Number.isFinite(value)
);

const removePlaybackCursor = () => {
  document.querySelectorAll(PLAYBACK_CURSOR_SELECTOR).forEach((element) => element.remove());
  document.querySelectorAll('.abcjs-highlight').forEach((element) => {
    element.classList.remove('abcjs-highlight');
  });
};

const updatePlaybackCursor = (event: abcjs.NoteTimingEvent) => {
  const eventElements = event.elements?.flat() || [];
  const scoreElement = eventElements.find((element) => (
    Boolean((element as unknown as SVGElement).ownerSVGElement)
  )) as unknown as SVGElement | undefined;
  const svg = scoreElement?.ownerSVGElement
    || document.querySelector<SVGSVGElement>('#paper svg');
  if (!svg || !isFiniteNumber(event.left) || !isFiniteNumber(event.top) || !isFiniteNumber(event.height)) {
    return;
  }

  document.querySelectorAll('.abcjs-highlight').forEach((element) => {
    element.classList.remove('abcjs-highlight');
  });

  let cursor = svg.querySelector<SVGLineElement>(PLAYBACK_CURSOR_SELECTOR);
  if (!cursor) {
    removePlaybackCursor();
    cursor = document.createElementNS(SVG_NAMESPACE, 'line');
    cursor.classList.add('abcjs-playback-cursor');
    cursor.setAttribute('aria-hidden', 'true');
    svg.appendChild(cursor);
  }

  cursor.setAttribute('x1', String(event.left));
  cursor.setAttribute('x2', String(event.left));
  cursor.setAttribute('y1', String(event.top));
  cursor.setAttribute('y2', String(event.top + event.height));

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('chorale-playback-cursor', { detail: event }));
  }
};

export interface MeasurePreviewRequest {
  sourceKey: string;
  measure: number;
  stop?: boolean;
  continuous?: boolean;
  endMeasure?: number;
  loop?: boolean;
  restart?: boolean;
}

type SelectionPlayback = { start: number; end: number; loop?: boolean; label?: string };

interface AudioPlayerProps {
  staffSoundTarget?: StaffSoundTarget | null;
  onCloseStaffSound?: () => void;
  onStaffInstrumentChange?: (staff: MixerStaff, program: number) => void;
  soundEditingDisabled?: boolean;
  tunes: abcjs.TuneObject[] | null;
  sourceKey?: string | null;
  documentId?: string;
  abcCode?: string;
  totalMeasures?: number;
  activeAnchor?: ScoreAnchor | null;
  measurePreviewRequest?: MeasurePreviewRequest | null;
  onPlaybackPositionChange?: (position: PlaybackPosition) => void;
  onPlaybackSourceRangesChange?: (ranges: PlaybackSourceRanges | null) => void;
  onWaterfallPlaybackChange?: (playback: WaterfallPlayback | null) => void;
  chordsEnabled?: boolean;
}

export const AudioPlayer: React.FC<AudioPlayerProps> = ({
  tunes,
  staffSoundTarget,
  onCloseStaffSound,
  onStaffInstrumentChange,
  soundEditingDisabled = false,
  sourceKey,
  documentId,
  abcCode = '',
  totalMeasures,
  activeAnchor,
  measurePreviewRequest,
  onPlaybackPositionChange,
  onPlaybackSourceRangesChange,
  onWaterfallPlaybackChange,
  chordsEnabled: controlledChordsEnabled,
}) => {

  useLayoutEffect(() => {
    if (!staffSoundTarget) return;
    const { host, trigger } = staffSoundTarget;
    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const width = host.offsetWidth || 390;
      const height = host.offsetHeight;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const top = rect.bottom + height + 8 <= window.innerHeight
        ? rect.bottom + 6 : Math.max(8, rect.top - height - 6);
      host.style.setProperty('left', `${left}px`);
      host.style.setProperty('top', `${top}px`);
    };
    position();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    observer?.observe(host);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => { observer?.disconnect(); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [staffSoundTarget]);

  const soundFontBaseVolume = 0.4;
  const synthControllerRef = useRef<any>(null);
  const renderedTune = tunes?.[0] || null;
  const sourceIdentity = renderedTune ? (sourceKey ?? renderedTune) : null;
  const [transport, setTransport] = useState({ identity: sourceIdentity, tune: renderedTune });
  if (transport.identity !== sourceIdentity) {
    setTransport({ identity: sourceIdentity, tune: renderedTune });
  }
  const currentTune = transport.tune;
  // abcjs rewrites noteTimings when the transport changes speed. Keep preview
  // boundaries in the original score-time coordinates used by seekTo.
  const previewTiming = React.useMemo(() => {
    if (!currentTune) return null;
    try {
      return {
        occurrences: collectPreparedMeasureOccurrences(currentTune, computeScoreMeasureMapping(currentTune)),
        duration: currentTune.getTotalTime(),
      };
    } catch { return null; }
  }, [currentTune]);
  const renderedTuneRef = useRef(renderedTune);
  useLayoutEffect(() => { renderedTuneRef.current = renderedTune; }, [renderedTune]);
  const mixerVoices = React.useMemo(() => {
    try { return currentTune ? describeMixerVoices(currentTune, abcCode) : []; } catch { return []; }
  }, [currentTune, abcCode]);
  const mixerStaves = React.useMemo(() => {
    try { return currentTune ? describeMixerStaves(currentTune, abcCode) : []; } catch { return []; }
  }, [currentTune, abcCode]);
  const [previewStopSignal, setPreviewStopSignal] = useState(0);
  const [mixerState, setMixerState] = useState(() => ({ documentId, settings: readVoiceMix(documentId) }));
  const storedSettings = mixerState.documentId === documentId ? mixerState.settings : readVoiceMix(documentId);
  const mixerSettings = React.useMemo(() => Object.fromEntries(Object.entries(storedSettings).map(([id, mix]) => [id, { muted: mix.muted, solo: mix.solo }])), [storedSettings]);
  if (mixerState.documentId !== documentId) setMixerState({ documentId, settings: mixerSettings });
  const mixerRef = useRef({ voices: mixerVoices, settings: staffListeningMix(mixerVoices, mixerStaves, mixerSettings) });
  useLayoutEffect(() => { mixerRef.current = { voices: mixerVoices, settings: staffListeningMix(mixerVoices, mixerStaves, mixerSettings) }; }, [mixerVoices, mixerStaves, mixerSettings]);
  const mixedTunes = useRef(new WeakMap<abcjs.TuneObject, abcjs.TuneObject>());
  const mixedTune = React.useCallback((tune: abcjs.TuneObject): abcjs.TuneObject => {
    if (typeof tune.setUpAudio !== 'function') return tune;
    let mixed = mixedTunes.current.get(tune);
    if (!mixed) {
      mixed = Object.create(tune) as abcjs.TuneObject;
      mixed.setUpAudio = (options) => mixVoiceSequence(tune.setUpAudio(options), mixerRef.current.voices, mixerRef.current.settings);
      mixedTunes.current.set(tune, mixed);
    }
    return mixed;
  }, []);
  const [loadedTransport, setLoadedTransport] = useState<typeof transport | null>(null);
  const isReady = Boolean(currentTune && loadedTransport === transport);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [localChordsEnabled, setLocalChordsEnabled] = useState<boolean>(controlledChordsEnabled ?? false);
  const chordsEnabled = controlledChordsEnabled ?? localChordsEnabled;
  const chordsOffRef = useRef<boolean>(true);
  useLayoutEffect(() => { chordsOffRef.current = !chordsEnabled; }, [chordsEnabled]);
  const [volume, setVolume] = useState<number>(0.8);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [audioError, setAudioError] = useState<{ message: string; retry?: 'initialize' | 'play' } | null>(null);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [totalDurationMs, setTotalDurationMs] = useState(0);
  const [currentMeasure, setCurrentMeasure] = useState<number | null>(null);
  const playbackProgressRef = useRef(0);
  const totalDurationMsRef = useRef(0);
  const isPlayingRef = useRef(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isChangingSpeed, setIsChangingSpeed] = useState(false);
  const pendingMixerFocusRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (isChangingSpeed) return;
    const control = pendingMixerFocusRef.current;
    pendingMixerFocusRef.current = null;
    if (document.activeElement === document.body && control?.isConnected) control.focus({ preventScroll: true });
  }, [isChangingSpeed, mixerSettings]);
  const [isStarting, setIsStarting] = useState(false);
  const playbackSpeedRef = useRef(1);
  const pendingSeekRef = useRef<number | null>(0);
  const latestSeekSecondsRef = useRef(0);
  const operationRef = useRef(0);
  const measurePreviewRef = useRef<SelectionPlayback | null>(null);
  const previewBoundaryRef = useRef<(preview: SelectionPlayback) => void>(() => {});
  const [loopLabel, setLoopLabel] = useState<string | null>(null);
  const handledPreviewRef = useRef<MeasurePreviewRequest | null>(null);
  const [synthGeneration, setSynthGeneration] = useState(0);
  const recoveryRef = useRef<{ transport: typeof transport; seconds: number; duration: number } | null>(null);
  const waterfallRef = useRef<WaterfallPlayback | null>(null);
  // Callback identity changes must not tear down the current audio transport.
  const callbacksRef = useRef({ onPlaybackPositionChange, onPlaybackSourceRangesChange, onWaterfallPlaybackChange });
  useLayoutEffect(() => {
    callbacksRef.current = { onPlaybackPositionChange, onPlaybackSourceRangesChange, onWaterfallPlaybackChange };
  }, [onPlaybackPositionChange, onPlaybackSourceRangesChange, onWaterfallPlaybackChange]);

  const getAudioContext = React.useCallback(() => {
    return (abcjs as any).synth?.activeAudioContext?.() ?? null;
  }, []);

  const getExactPosition = React.useCallback(() => readWaterfallPosition(
    synthControllerRef.current?.midiBuffer,
    getAudioContext(),
    playbackSpeedRef.current,
    pendingSeekRef.current ?? playbackProgressRef.current * totalDurationMsRef.current / 1000 * playbackSpeedRef.current,
  ), [getAudioContext]);

  useEffect(() => {
    onWaterfallPlaybackChange?.(waterfallRef.current);
  }, [onWaterfallPlaybackChange]);

  const [prevSourceIdentity, setPrevSourceIdentity] = useState(sourceIdentity);
  if (sourceIdentity !== prevSourceIdentity) {
    setPrevSourceIdentity(sourceIdentity);
    setPlaybackProgress(0);
    setTotalDurationMs(0);
    setCurrentMeasure(null);
    setIsPlaying(false);
    setAudioError(null);
    setPlaybackSpeed(1);
    setIsChangingSpeed(false);
    setIsStarting(false);
  }

  const audioContainerRef = useRef<HTMLDivElement>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const effectiveVolume = isMuted ? 0 : volume;

  const updatePlaybackPosition = React.useCallback((next: {
    progress?: number;
    durationMs?: number;
    playing?: boolean;
  }) => {
    const progress = next.progress ?? playbackProgressRef.current;
    const durationMs = next.durationMs ?? totalDurationMsRef.current;
    const playing = next.playing ?? isPlayingRef.current;

    playbackProgressRef.current = progress;
    totalDurationMsRef.current = durationMs;
    isPlayingRef.current = playing;
    setPlaybackProgress(progress);
    setTotalDurationMs(durationMs);
    setIsPlaying(playing);
    callbacksRef.current.onPlaybackPositionChange?.({
      currentSeconds: durationMs > 0 ? progress * durationMs / 1000 * playbackSpeedRef.current : 0,
      isPlaying: playing,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('chorale-playback-state', { detail: { isPlaying: playing } }));
    }
    if (!playing) callbacksRef.current.onPlaybackSourceRangesChange?.(null);
  }, []);

  // Master volume control using WebAudio GainNode
  useEffect(() => {
    const synthApi = (abcjs as any).synth;
    if (!synthApi || typeof synthApi.activeAudioContext !== 'function') return;

    try {
      const audioCtx = synthApi.activeAudioContext();
      if (!audioCtx || typeof audioCtx.createGain !== 'function') return;

      if (!masterGainRef.current || masterGainRef.current.context !== audioCtx) {
        const gainNode = audioCtx.createGain();
        gainNode.connect(audioCtx.destination);

        const originalConnect = AudioNode.prototype.connect;
        (AudioNode.prototype as any).connect = function (this: AudioNode, destination: any, output?: number, input?: number) {
          if (destination === audioCtx.destination) {
            return (originalConnect as any).call(this, gainNode, output, input);
          }
          return (originalConnect as any).call(this, destination, output, input);
        };

        masterGainRef.current = gainNode;
      }

      masterGainRef.current?.gain.setValueAtTime(effectiveVolume, audioCtx.currentTime);
    } catch (err) {
      console.error('Error setting master volume gain:', err);
    }
  }, [effectiveVolume]);

  // Primary synth initialization on tune change
  useEffect(() => {
    removePlaybackCursor();
    measurePreviewRef.current = null;
    setLoopLabel(null);
    operationRef.current += 1;
    const recovery = recoveryRef.current?.transport === transport ? recoveryRef.current : null;
    recoveryRef.current = null;
    const initialSeconds = recovery?.seconds ?? 0;
    pendingSeekRef.current = initialSeconds;
    latestSeekSecondsRef.current = initialSeconds;
    playbackSpeedRef.current = 1;
    waterfallRef.current = null;
    callbacksRef.current.onWaterfallPlaybackChange?.(null);
    callbacksRef.current.onPlaybackSourceRangesChange?.(null);
    callbacksRef.current.onPlaybackPositionChange?.({ currentSeconds: initialSeconds, isPlaying: false });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('chorale-playback-state', { detail: { isPlaying: false } }));
    }

    if (!currentTune) {
      playbackProgressRef.current = 0;
      totalDurationMsRef.current = 0;
      isPlayingRef.current = false;
      return;
    }

    playbackProgressRef.current = 0;
    totalDurationMsRef.current = 0;
    isPlayingRef.current = false;

    let synthControl: any;
    let cancelled = false;
    const publishNotes = (notes: WaterfallPlayback['notes']) => {
      if (cancelled) return;
      const playback = {
        notes,
        getPosition: () => cancelled ? { currentSeconds: 0, isPlaying: false } : getExactPosition(),
      };
      waterfallRef.current = playback;
      callbacksRef.current.onWaterfallPlaybackChange?.(playback);
    };

    const initSynth = async () => {
      try {
        const synthApi = (abcjs as any).synth;
        if (!synthApi || (synthApi.isSupported && !synthApi.isSupported())) {
          setAudioError({ message: 'WebAudio is not supported in this browser environment.' });
          setLoadedTransport(null);
          return;
        }

        if (!recovery) setAudioError(null);

        // Create audio synth controller
        synthControl = new synthApi.SynthController();
        synthControllerRef.current = synthControl;
        const isPickup = currentTune ? isFirstMeasurePickup(currentTune as any) : false;
        const firstMeasureNumber = isPickup ? 0 : 1;

        if (audioContainerRef.current) {
          audioContainerRef.current.innerHTML = '';
          synthControl.load(
            audioContainerRef.current,
            {
              onEvent: (event: abcjs.NoteTimingEvent) => {
                if (cancelled) return;
                if (event) {
                  updatePlaybackCursor(event);
                  if (isFiniteNumber(event.measureNumber)) {
                    setCurrentMeasure(event.measureNumber + firstMeasureNumber);
                  }
                  const starts = event.startCharArray || (typeof event.startChar === 'number' ? [event.startChar] : []);
                  const ends = event.endCharArray || (typeof event.endChar === 'number' ? [event.endChar] : []);
                  callbacksRef.current.onPlaybackSourceRangesChange?.(starts.length ? { starts, ends } : null);
                }
              },
              onBeat: (beatNumber: number, totalBeats: number, totalTime: number) => {
                if (cancelled) return;
                const beatsPerMeasure = currentTune.getBeatsPerMeasure?.() || 0;
                if (beatsPerMeasure > 0) {
                  setCurrentMeasure(Math.max(firstMeasureNumber, Math.floor(beatNumber / beatsPerMeasure) + firstMeasureNumber));
                }
                updatePlaybackPosition({
                  progress: totalBeats > 0 ? beatNumber / totalBeats : 0,
                  durationMs: totalTime,
                });
              },
              onReady: () => {
                if (cancelled) {
                  synthControl.destroy?.();
                  return;
                }
                synchronizeSynthTimingTempo(synthControl.timer, synthControl.midiBuffer, synthControl.visualObj ?? currentTune);
                if (pendingSeekRef.current !== null) {
                  seekSynthExactly(synthControl, getAudioContext(), pendingSeekRef.current / playbackSpeedRef.current,
                    totalDurationMsRef.current / 1000);
                  pendingSeekRef.current = null;
                }
              },
              onFinished: () => {
                if (cancelled) return;
                const preview = measurePreviewRef.current;
                if (preview && isPlayingRef.current) {
                  previewBoundaryRef.current(preview);
                  return;
                }
                measurePreviewRef.current = null;
                pendingSeekRef.current = 0;
                latestSeekSecondsRef.current = 0;
                setCurrentMeasure(null);
                updatePlaybackPosition({ progress: 0, playing: false });
                if (synthControllerRef.current) {
                  synthControllerRef.current.isStarted = false;
                }
                removePlaybackCursor();
                callbacksRef.current.onPlaybackSourceRangesChange?.(null);
              },
            },
            {
              displayLoop: true,
              displayRestart: true,
              displayPlay: true,
              displayProgress: true,
              // abcjs setWarp updates this input even when our own speed control is used.
              displayWarp: true,
            }
          );
        }

        const createSynth = new synthApi.CreateSynth();
        await initAbcjsSynth(createSynth, {
          visualObj: mixedTune(currentTune),
          soundFontVolumeMultiplier: soundFontBaseVolume,
          chordsOff: chordsOffRef.current,
          pan: [0],
        });

        if (cancelled) return;
        publishNotes(waterfallNotesFromSequence(createSynth));
        const sequenceCallback = (tracks: SynthSequenceNote[][]) => {
          publishNotes(waterfallNotesFromNoteMap(tracks, secondsPerWholeNote(
            synthControl.midiBuffer ?? createSynth, playbackSpeedRef.current,
          )));
        };

        const visualTune = mixedTune(renderedTuneRef.current ?? currentTune);
        try {
          await synthControl.setTune(visualTune, false, {
            chordsOff: chordsOffRef.current,
            sequenceCallback,
            soundFontUrl: 'https://paulrosen.github.io/midi-js-soundfonts/abcjs/',
            soundFontVolumeMultiplier: soundFontBaseVolume,
          });
        } catch (sfErr) {
          if (cancelled) return;
          console.warn('SoundFont setTune failed, using built-in synth:', sfErr);
          await synthControl.setTune(visualTune, false, {
            chordsOff: chordsOffRef.current,
            sequenceCallback,
            soundFontVolumeMultiplier: soundFontBaseVolume,
          });
        }

        if (cancelled) { synthControl.destroy?.(); return; }
        const totalTime = recovery?.duration ?? currentTune.getTotalTime?.();
        if (Number.isFinite(totalTime) && totalTime > 0) {
          updatePlaybackPosition({ durationMs: totalTime * 1000, progress: initialSeconds / totalTime });
        }
        setLoadedTransport(transport);
      } catch (err: any) {
        if (cancelled) return;
        console.error('Error initializing audio synth:', err);
        setAudioError({ message: 'Could not initialize audio synthesizer.', retry: 'initialize' });
        setLoadedTransport(null);
        waterfallRef.current = null;
        callbacksRef.current.onWaterfallPlaybackChange?.(null);
      }
    };

    initSynth();

    return () => {
      cancelled = true;
      operationRef.current += 1;
      waterfallRef.current = null;
      callbacksRef.current.onWaterfallPlaybackChange?.(null);
      if (synthControl) {
        try {
          synthControl.pause();
          synthControl.isStarted = false;
          synthControl.destroy?.();
        } catch {}
      }
      if (synthControllerRef.current === synthControl) {
        synthControllerRef.current = null;
      }
      removePlaybackCursor();
      callbacksRef.current.onPlaybackPositionChange?.({ currentSeconds: 0, isPlaying: false });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('chorale-playback-state', { detail: { isPlaying: false } }));
      }
    };
  }, [currentTune, transport, synthGeneration, soundFontBaseVolume, chordsEnabled, getAudioContext, getExactPosition, updatePlaybackPosition, mixedTune]);

  useEffect(() => {
    const controller = synthControllerRef.current;
    if (!controller || !renderedTune || controller.visualObj === mixedTune(renderedTune)) return;
    removePlaybackCursor();
    rebindSynthTimingTarget(controller, mixedTune(renderedTune), getAudioContext());
    if (!isPlayingRef.current) callbacksRef.current.onPlaybackSourceRangesChange?.(null);
  }, [renderedTune, currentTune, getAudioContext, mixedTune]);

  const seekTo = React.useCallback((position: number, units?: 'seconds') => {
    const controller = synthControllerRef.current;
    if (!controller) return;
    const duration = totalDurationMsRef.current / 1000;
    const speed = playbackSpeedRef.current;
    const seconds = units === 'seconds' ? position / speed : position * duration;
    const sought = seekSynthExactly(controller, getAudioContext(), seconds, duration);
    pendingSeekRef.current = sought.seconds * speed;
    latestSeekSecondsRef.current = sought.seconds * speed;
    updatePlaybackPosition({ progress: sought.progress });
  }, [getAudioContext, updatePlaybackPosition]);

  const applyAnchorSeek = React.useCallback((anchor: ScoreAnchor) => {
    if (!synthControllerRef.current || !currentTune) return;
    if (anchor.playbackSeconds !== undefined) {
      seekTo(anchor.playbackSeconds, 'seconds');
    } else if (anchor.playbackFraction !== undefined) {
      seekTo(Math.max(0, Math.min(1, anchor.playbackFraction)));
    } else {
      const totalBeats = currentTune.getTotalBeats?.() || 0;
      const beatsPerMeasure = currentTune.getBeatsPerMeasure?.() || 0;
      if (totalBeats > 0 && beatsPerMeasure > 0) {
        const selectedBeat = Math.max(0, (anchor.startMeasure - 1) * beatsPerMeasure + (anchor.beat || 1) - 1);
        seekTo(Math.max(0, Math.min(1, selectedBeat / totalBeats)));
      }
    }
  }, [currentTune, seekTo]);

  const appliedAnchorRef = useRef<{ anchor: ScoreAnchor; transport: typeof transport } | null>(null);
  useEffect(() => {
    if (!activeAnchor) { appliedAnchorRef.current = null; return; }
    if (!isReady) return;
    // A replacement controller restores the latest transport position. Do not
    // overwrite that recovery (or Stop) with an unchanged earlier selection.
    if (appliedAnchorRef.current?.anchor === activeAnchor && appliedAnchorRef.current.transport === transport) return;
    measurePreviewRef.current = null;
    setLoopLabel(null);
    applyAnchorSeek(activeAnchor);
    appliedAnchorRef.current = { anchor: activeAnchor, transport };
  }, [activeAnchor, applyAnchorSeek, isReady, transport]);

  const schedulePreviewAudioStop = React.useCallback(() => {
    const preview = measurePreviewRef.current;
    const context = getAudioContext();
    if (!preview || !context) return;
    const remaining = Math.max(0, preview.end - getExactPosition().currentSeconds) / playbackSpeedRef.current;
    const operation = operationRef.current;
    // Schedule on the audio clock as well as clearing the UI at the boundary.
    // Sound must stop even when animation frames are throttled in a hidden tab.
    const sources = synthControllerRef.current?.midiBuffer?.directSource ?? [];
    // The audio-clock stop also drives looping when animation frames are throttled.
    sources[0]?.addEventListener?.('ended', () => {
      if (operationRef.current === operation && measurePreviewRef.current === preview && isPlayingRef.current) {
        previewBoundaryRef.current(preview);
      }
    }, { once: true });
    for (const source of sources) {
      source.stop(context.currentTime + remaining);
    }
  }, [getAudioContext, getExactPosition]);

  const handlePlayToggle = React.useCallback(async (preview: SelectionPlayback | undefined = measurePreviewRef.current ?? undefined) => {
    measurePreviewRef.current = preview ?? null;
    setLoopLabel(preview?.loop ? preview.label ?? 'selection' : null);
    const controller = synthControllerRef.current;
    if (!controller) return;
    const operation = ++operationRef.current;
    if (isPlayingRef.current) {
      controller.pause();
      controller.isStarted = false;
      const position = getExactPosition();
      pendingSeekRef.current = null;
      latestSeekSecondsRef.current = position.currentSeconds;
      const { progress } = seekSynthExactly(controller, getAudioContext(),
        position.currentSeconds / playbackSpeedRef.current, totalDurationMsRef.current / 1000);
      updatePlaybackPosition({
        playing: false,
        progress,
      });
      return;
    }

    updatePlaybackPosition({ playing: true });
    setIsStarting(true);
    setAudioError(null);
    try {
      const context = getAudioContext();
      if (context?.state === 'suspended') await context.resume();
      if (synthControllerRef.current !== controller || operationRef.current !== operation) return;
      const promise = controller.play();
      if (promise?.then) await promise;
      if (synthControllerRef.current !== controller || operationRef.current !== operation) {
        controller.pause();
        controller.isStarted = false;
        if (synthControllerRef.current === controller) {
          seekTo(latestSeekSecondsRef.current, 'seconds');
        }
        return;
      }
      // Selection before first Play may predate creation of the real buffer.
      // Resume otherwise keeps the engine's exact paused offset.
      if (pendingSeekRef.current !== null) {
        const seconds = pendingSeekRef.current;
        seekTo(seconds, 'seconds');
        pendingSeekRef.current = null;
      }
      schedulePreviewAudioStop();
    } catch (error) {
      if (synthControllerRef.current !== controller || operationRef.current !== operation) return;
      controller.pause?.();
      controller.isStarted = false;
      updatePlaybackPosition({ playing: false });
      setAudioError({ message: 'Could not start audio playback.', retry: 'play' });
      waterfallRef.current = null;
      callbacksRef.current.onWaterfallPlaybackChange?.(null);
      console.error('Error starting audio:', error);
    } finally {
      if (synthControllerRef.current === controller) setIsStarting(false);
    }
  }, [getExactPosition, getAudioContext, seekTo, updatePlaybackPosition, schedulePreviewAudioStop]);

  const handleStop = React.useCallback(() => {
    setPreviewStopSignal((value) => value + 1);
    const controller = synthControllerRef.current;
    if (!controller) return;
    operationRef.current += 1;
    measurePreviewRef.current = null;
    setLoopLabel(null);
    controller.pause();
    controller.restart?.();
    controller.isStarted = false;
    seekTo(0);
    setCurrentMeasure(null);
    updatePlaybackPosition({ progress: 0, playing: false });
    removePlaybackCursor();
  }, [seekTo, updatePlaybackPosition]);

  // A source edit rebuilds the transport asynchronously. Consume each request
  // once, only when the synth belongs to the exact committed document/source.
  useEffect(() => {
    if (!measurePreviewRequest || handledPreviewRef.current === measurePreviewRequest) return;
    if (measurePreviewRequest.sourceKey !== sourceKey || !isReady || isChangingSpeed) return;
    handledPreviewRef.current = measurePreviewRequest;
    if (measurePreviewRequest.stop || (isPlayingRef.current && !measurePreviewRequest.restart)) {
      handleStop();
      return;
    }
    if (!currentTune) return;
    try {
      const occurrences = previewTiming?.occurrences ?? [];
      const occurrence = selectMeasureWithRepeats(measurePreviewRequest.measure, occurrences, getExactPosition().currentSeconds);
      if (!occurrence) throw new Error('Measure timing is unavailable.');
      const index = occurrences.indexOf(occurrence);
      const endMeasure = measurePreviewRequest.endMeasure ?? measurePreviewRequest.measure;
      const nextOutside = measurePreviewRequest.endMeasure === undefined ? occurrences[index + 1]
        : occurrences.slice(index + 1).find((next) => next.measure < measurePreviewRequest.measure || next.measure > endMeasure);
      const end = nextOutside?.startTimeSec ?? previewTiming?.duration ?? 0;
      if (!(end > occurrence.startTimeSec)) throw new Error('Measure timing is unavailable.');
      if (isPlayingRef.current) handleStop();
      if (synthControllerRef.current?.isLooping) synthControllerRef.current.toggleLoop();
      seekTo(occurrence.startTimeSec, 'seconds');
      measurePreviewRef.current = null;
      void handlePlayToggle(measurePreviewRequest.continuous ? undefined : {
        start: occurrence.startTimeSec, end, loop: measurePreviewRequest.loop,
        label: formatAnchorLabel({ startMeasure: measurePreviewRequest.measure, endMeasure }) ?? undefined,
      });
    } catch {
      setAudioError({ message: 'Could not play this selection: playback timing is unavailable.' });
    }
  }, [measurePreviewRequest, sourceKey, isReady, isChangingSpeed, currentTune, previewTiming, getExactPosition, seekTo, handlePlayToggle, handleStop]);

  const finishPreview = React.useCallback((preview: SelectionPlayback) => {
    if (measurePreviewRef.current !== preview || !isPlayingRef.current) return;
    operationRef.current += 1;
    measurePreviewRef.current = null;
    const controller = synthControllerRef.current;
    controller?.pause();
    if (controller) controller.isStarted = false;
    seekTo(preview.start, 'seconds');
    updatePlaybackPosition({ playing: false });
    setCurrentMeasure(null);
    removePlaybackCursor();
    if (preview.loop) void handlePlayToggle(preview);
    else setLoopLabel(null);
  }, [seekTo, updatePlaybackPosition, handlePlayToggle]);
  useLayoutEffect(() => { previewBoundaryRef.current = finishPreview; }, [finishPreview]);

  // Follow the audio clock so pauses, tempo changes, and tab throttling cannot
  // turn a single-measure preview into continuous score playback.
  useEffect(() => {
    if (!isPlaying) return;
    let frame: number;
    const checkBoundary = () => {
      const preview = measurePreviewRef.current;
      if (preview && getExactPosition().currentSeconds >= preview.end) {
        finishPreview(preview);
        if (!preview.loop) return;
      }
      frame = window.requestAnimationFrame(checkBoundary);
    };
    frame = window.requestAnimationFrame(checkBoundary);
    return () => window.cancelAnimationFrame(frame);
  }, [isPlaying, getExactPosition, finishPreview]);

  const handleSpeedChange = async (speed: number, reason: 'speed' | 'voices' = 'speed') => {
    const controller = synthControllerRef.current;
    if (!controller?.setWarp || !Number.isFinite(speed) || speed <= 0) return;
    const operation = ++operationRef.current;
    const position = getExactPosition();
    const wasPlaying = isPlayingRef.current;
    const duration = totalDurationMsRef.current / 1000 * playbackSpeedRef.current;
    const progress = duration > 0 ? position.currentSeconds / duration : 0;
    controller.pause();
    controller.isStarted = false;
    seekSynthExactly(controller, getAudioContext(), position.currentSeconds / playbackSpeedRef.current,
      totalDurationMsRef.current / 1000);
    playbackSpeedRef.current = speed;
    pendingSeekRef.current = position.currentSeconds;
    latestSeekSecondsRef.current = position.currentSeconds;
    setPlaybackSpeed(speed);
    setIsChangingSpeed(true);
    setAudioError(null);
    updatePlaybackPosition({ playing: false, progress, durationMs: duration / speed * 1000 });
    try {
      // Pause first so abcjs cannot asynchronously restart an obsolete request.
      await controller.setWarp(speed * 100);
      if (synthControllerRef.current !== controller || operationRef.current !== operation) {
        controller.pause();
        controller.isStarted = false;
        if (synthControllerRef.current === controller) {
          seekTo(latestSeekSecondsRef.current, 'seconds');
        }
        return;
      }
      seekTo(latestSeekSecondsRef.current, 'seconds');
      if (wasPlaying) {
        const promise = controller.play();
        if (promise?.then) await promise;
        if (synthControllerRef.current !== controller || operationRef.current !== operation) {
          controller.pause();
          controller.isStarted = false;
          if (synthControllerRef.current === controller) seekTo(latestSeekSecondsRef.current, 'seconds');
          return;
        }
        pendingSeekRef.current = null;
        updatePlaybackPosition({ playing: true });
        schedulePreviewAudioStop();
      }
    } catch (error) {
      if (synthControllerRef.current !== controller || !currentTune) return;
      // A rejected abcjs go() leaves isLoading stuck after destroying the old
      // timer. Replace that controller instead of letting Play poll forever.
      recoveryRef.current = { transport, seconds: latestSeekSecondsRef.current, duration };
      setLoadedTransport(null);
      setPlaybackSpeed(1);
      playbackSpeedRef.current = 1;
      setCurrentMeasure(null);
      setIsStarting(false);
      updatePlaybackPosition({ playing: false });
      setAudioError({ message: reason === 'voices' ? 'Could not update voice sounds. Playback is paused at 1×; try again.' : 'Could not change playback speed. Playback is paused at 1×; try again.' });
      waterfallRef.current = null;
      callbacksRef.current.onWaterfallPlaybackChange?.(null);
      setSynthGeneration((generation) => generation + 1);
      console.error('Error changing audio speed:', error);
    } finally {
      if (synthControllerRef.current === controller) setIsChangingSpeed(false);
    }
  };

  const handleMixChange = async (settings: VoiceMixSettings) => {
    pendingMixerFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    mixerRef.current = { voices: mixerVoices, settings: staffListeningMix(mixerVoices, mixerStaves, settings) };
    setMixerState({ documentId, settings });
    writeVoiceMix(documentId, settings);
    await handleSpeedChange(playbackSpeedRef.current, 'voices');
  };

  // Keep the native slider's endpoints exact while offering roughly 100 ms steps.
  const seekSteps = Math.max(1, Math.ceil(totalDurationMs / 100));
  const handleSeekTrackChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!synthControllerRef.current || !isReady || totalDurationMs <= 0) return;
    measurePreviewRef.current = null;
    setLoopLabel(null);
    seekTo(event.currentTarget.valueAsNumber / seekSteps);
  };

  const formatTime = (ms: number) => {
    if (!Number.isFinite(ms) || ms <= 0) return '0:00';
    const totalSeconds = Math.floor(ms / 1000);
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const currentMs = playbackProgress * totalDurationMs;
  const fallbackMeasureTotal = (() => {
    const tune = tunes?.[0];
    const totalBeats = tune?.getTotalBeats?.() || 0;
    const beatsPerMeasure = tune?.getBeatsPerMeasure?.() || 0;
    return totalBeats > 0 && beatsPerMeasure > 0
      ? Math.ceil(totalBeats / beatsPerMeasure)
      : 0;
  })();
  const displayedMeasureTotal = totalMeasures && totalMeasures > 0
    ? totalMeasures
    : fallbackMeasureTotal;

  return (
    <div className="audio-player-card glass-panel">
      <div className="player-header">
        <h3 className="section-title">
          <Music2 className="w-4 h-4 inline mr-2 text-emerald-400" />
          Piano Audio Synthesizer
        </h3>
        {!currentTune && <span className="status-pill loading">No Score Loaded</span>}
        {isReady && <span className="status-pill ready">Synth Ready</span>}
      </div>
      {currentTune && (audioError ? (
        <div className="playback-feedback error">
          <span role="alert">{audioError.message}</span>
          {audioError.retry && <button type="button" onClick={() => {
            if (audioError.retry === 'play') void handlePlayToggle();
            else {
              setAudioError(null);
              setSynthGeneration((generation) => generation + 1);
            }
          }}>Retry audio</button>}
        </div>
      ) : !isReady ? (
        <p className="playback-feedback" role="status">Buffering Audio...</p>
      ) : null)}

      <div ref={audioContainerRef} className="abcjs-synth-container hidden-synth" />

      {staffSoundTarget?.host.isConnected && mixerStaves.some((staff) => staff.id === staffSoundTarget.staffId) && createPortal(
        <VoicesPanel key={`${documentId}:${sourceKey}:${staffSoundTarget.staffId}`} voices={mixerStaves} settings={mixerSettings}
          activeStaffId={staffSoundTarget.staffId} visibleStaffIds={staffSoundTarget.staffIds}
          title={staffSoundTarget.label} onProgramChange={(id, program) => {
            const staff = mixerStaves.find((entry) => entry.id === id);
            if (staff) onStaffInstrumentChange?.(staff, program);
          }}
          disabled={soundEditingDisabled || !isReady || isChangingSpeed || isStarting}
          volume={effectiveVolume} stopSignal={previewStopSignal} mainPlaying={isPlaying}
          onChange={handleMixChange}
          onBeforePreview={() => { if (isPlayingRef.current) void handlePlayToggle(); }}
          onClose={(restoreFocus = true) => { onCloseStaffSound?.(); if (restoreFocus) staffSoundTarget.trigger.focus(); }} />,
        staffSoundTarget.host)}
      <div className="player-controls-bar">
        <div className="main-play-buttons">
          <button
            className={`btn btn-primary btn-circle ${!isReady ? 'opacity-50 cursor-not-allowed' : ''}`}
            onClick={() => { void handlePlayToggle(); }}
            disabled={!isReady || isChangingSpeed || (!isPlaying && isStarting)}
            title={isPlaying ? 'Pause Audio' : 'Play Piano Synthesizer'}
          >
            {isPlaying ? (
              <Pause className="w-5 h-5 fill-current" />
            ) : (
              <Play className="w-5 h-5 fill-current ml-0.5" />
            )}
          </button>

          <button
            className="btn btn-secondary btn-circle"
            onClick={handleStop}
            disabled={!isReady && !isPlaying}
            title="Stop & Reset"
          >
            <Square className="w-4 h-4 fill-current" />
          </button>
        </div>

        <div className="playback-progress" aria-label="Playback position">
          <div className="playback-progress-meta">
            <div className="playback-progress-time">
              <strong>{formatTime(currentMs)}</strong>
              <span>/ {totalDurationMs > 0 ? formatTime(totalDurationMs) : '--:--'}</span>
            </div>
          </div>
          <input
            type="range"
            className="playback-progress-track"
            min={0}
            max={seekSteps}
            value={Math.round(playbackProgress * seekSteps)}
            onChange={handleSeekTrackChange}
            aria-label="Seek playback"
            aria-valuetext={`${formatTime(currentMs)} of ${formatTime(totalDurationMs)}`}
            disabled={!isReady || totalDurationMs <= 0}
          />
        </div>

        <div className="playback-status-stack">
          <span className="playback-measure-pill" aria-label="Current measure">
            {`m. ${currentMeasure ?? '—'} / ${displayedMeasureTotal || '—'}`}
          </span>

          <div className="playback-selection-slot" aria-label="Playback selection">
            {loopLabel ? <div className="playback-loop-pill"><span>Looping {loopLabel}</span></div> : activeAnchor ? (
              <div className="playback-loop-pill">
                <span>Selected {formatAnchorLabel(activeAnchor)}</span>
              </div>
            ) : (
              <span className="playback-selection-empty">No selection</span>
            )}
          </div>
        </div>

        <label className="playback-speed-control">
          <span className="sr-only">Playback speed</span>
          <select
            aria-label="Playback speed"
            value={playbackSpeed}
            onChange={(event) => { void handleSpeedChange(Number(event.target.value)); }}
            disabled={!isReady || isChangingSpeed || isStarting}
          >
            {[0.5, 0.75, 1, 1.25, 1.5, 2].map((speed) => <option key={speed} value={speed}>{speed}×</option>)}
          </select>
        </label>

        <button
          type="button"
          className={`btn btn-ghost btn-sm${chordsEnabled ? ' is-active' : ''}`}
          aria-pressed={chordsEnabled}
          title="Toggle chord-symbol accompaniment (gchord)"
          onClick={() => {
            const next = !chordsEnabled;
            chordsOffRef.current = !next;
            recoveryRef.current = {
              transport,
              seconds: getExactPosition().currentSeconds,
              duration: totalDurationMsRef.current / 1000 * playbackSpeedRef.current,
            };
            setLocalChordsEnabled(next);
            setIsPlaying(false);
            setPlaybackSpeed(1);
            setLoadedTransport(null);
            setSynthGeneration((generation) => generation + 1);
          }}
          disabled={!isReady || isChangingSpeed || isStarting}
        >
          Chords
        </button>

        <div className="control-slider-group">
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => setIsMuted(!isMuted)}
            title={isMuted ? 'Unmute' : 'Mute'}
          >
            {isMuted || volume === 0 ? (
              <VolumeX className="w-4 h-4 text-rose-400" />
            ) : (
              <Volume2 className="w-4 h-4 text-emerald-400" />
            )}
          </button>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={isMuted ? 0 : volume}
            onChange={(e) => {
              setVolume(Number(e.target.value));
              if (isMuted) setIsMuted(false);
            }}
            aria-label="Volume"
            aria-valuetext={`${Math.round(effectiveVolume * 100)}%`}
            className="audio-slider"
          />
          <span className="slider-value">{Math.round((isMuted ? 0 : volume) * 100)}%</span>
        </div>
      </div>
    </div>
  );
};
