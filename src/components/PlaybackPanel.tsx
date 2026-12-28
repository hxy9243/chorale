import './analysis.css';

interface PlaybackPanelProps {
  hasScore: boolean;
  chordsEnabled: boolean;
  onChordsEnabledChange: (enabled: boolean) => void;
}

export const PlaybackPanel = ({
  hasScore,
  chordsEnabled,
  onChordsEnabledChange,
}: PlaybackPanelProps) => (
  <div className="analysis-panel">
    <h3>Playback controls</h3>
    <fieldset disabled={!hasScore} className="analysis-lenses">
      <legend className="sr-only">Playback options</legend>
      <label className="analysis-switch-row">
        <span>
          <strong>Chord accompaniment</strong>
          <small>Synthesize accompaniment from quoted chord symbols (e.g. &ldquo;C&rdquo;, &ldquo;G7&rdquo;).</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label="Chord accompaniment"
          checked={chordsEnabled}
          onChange={(e) => onChordsEnabledChange(e.target.checked)}
        />
      </label>
    </fieldset>
    {!hasScore && <p className="analysis-status">Open a score to adjust playback.</p>}
  </div>
);
