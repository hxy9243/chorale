import type { useAppearance } from '../hooks/useAppearance';
import { HALLS, THEMES, STUDIO_ACCENTS } from '../utils/appearance';

type AppearanceSettingsProps = {
  appearance: ReturnType<typeof useAppearance>;
  interfaceZoom: number;
  onInterfaceZoomChange(value: number): void;
};

export function AppearanceSettings({ appearance, interfaceZoom, onInterfaceZoomChange }: AppearanceSettingsProps) {
  return (
    <>
      <div className="appearance-preferences">
        <div className="appearance-intro"><h3>Appearance</h3><p>Choose a theme and the color around your score.</p></div>
        <fieldset className="appearance-theme-fieldset">
          <legend>Theme</legend>
          <div className="appearance-theme-options">
            {THEMES.map((theme) => (
              <label className="appearance-theme-option" key={theme}>
                <input type="radio" name="chorale-theme" value={theme}
                  checked={appearance.theme === theme} onChange={() => appearance.changeTheme(theme)} />
                <span><strong>{theme === 'recital' ? 'Recital' : theme === 'studio' ? 'Studio' : 'Match system'}</strong>
                  <small>{theme === 'recital' ? 'Dark hall' : theme === 'studio' ? 'Light workspace' : 'Follow your device'}</small></span>
              </label>
            ))}
          </div>
        </fieldset>
        {appearance.resolvedTheme === 'studio' ? (
          <fieldset aria-describedby="hall-color-help">
            <legend>Accent color</legend>
            <div className="appearance-hall-options">
              {STUDIO_ACCENTS.map((accent) => (
                <label className="appearance-hall-option appearance-accent-option" data-studio-accent={accent} key={accent}>
                  <input type="radio" name="chorale-studio-accent" value={accent}
                    checked={appearance.studioAccent === accent} onChange={() => appearance.changeStudioAccent(accent)} />
                  <span className="appearance-hall-swatch" aria-hidden="true"><i /><i /><i /></span>
                  <span>{accent[0].toUpperCase() + accent.slice(1)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
        <fieldset className="appearance-hall-fieldset" aria-describedby="hall-color-help">
          <legend>Hall color</legend>
          <div className="appearance-hall-options">
            {HALLS.map((hall) => (
              <label className="appearance-hall-option" data-hall={hall} key={hall}>
                <input type="radio" name="chorale-hall" value={hall}
                  checked={appearance.hall === hall} onChange={() => appearance.changeHall(hall)} />
                <span className="appearance-hall-swatch" aria-hidden="true"><i /><i /><i /></span>
                <span>{hall[0].toUpperCase() + hall.slice(1)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        )}
        <p className="appearance-help" id="hall-color-help">{appearance.resolvedTheme === 'studio'
          ? 'Adds a subtle tint around the score. Sound and context colors stay consistent.'
          : 'Changes the hall around the score. Sound and context colors stay consistent.'}</p>
      </div>
      <h3>Interface scale</h3>
      <p>Increase text and controls throughout Chorale. You can also use Ctrl/Cmd + scroll.</p>
      <div className="ai-interface-scale-control">
        <label htmlFor="interface-scale">Interface scale</label>
        <output htmlFor="interface-scale">{interfaceZoom}%</output>
        <input
          id="interface-scale"
          type="range"
          min="80"
          max="160"
          step="10"
          value={interfaceZoom}
          onChange={(event) => onInterfaceZoomChange(Number(event.target.value))}
        />
        <button type="button" onClick={() => onInterfaceZoomChange(100)}>
          Reset to 100%
        </button>
      </div>
    </>
  );
}
