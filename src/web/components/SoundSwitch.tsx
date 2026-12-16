import { setSound } from "../audio/core";
import { useSound } from "../audio/useSound";
import { IconMute, IconSound } from "./Icons";

/** Sound coming back on is heard: one touch of the service bell. The mixer is fetched only then. */
function ring(): void {
  void import("../audio/sfx").then(({ sfx }) => sfx("bell", { gain: 0.8 })).catch(() => undefined);
}

interface SoundSwitchProps {
  /** "icon" is the round button in the top rail; "word" spells the state out, for the home page. */
  variant?: "icon" | "word";
  className?: string;
}

/** Sound on or off. The choice is remembered. */
export function SoundSwitch({ variant = "icon", className = "" }: SoundSwitchProps) {
  const { on } = useSound();
  const label = on ? "Sound is on. Turn it off." : "Sound is off. Turn it on.";
  return (
    <button
      type="button"
      className={`${variant === "icon" ? "iconbtn iconbtn--sound" : "soundword"}${on ? " is-on" : ""} ${className}`.trim()}
      aria-pressed={on}
      aria-label={label}
      title={on ? "Sound on" : "Sound off"}
      data-sfx="none"
      onClick={() => {
        setSound({ on: !on });
        if (!on) ring();
      }}
    >
      {on ? <IconSound /> : <IconMute />}
      {variant === "word" && <span>{on ? "Sound on" : "Sound off"}</span>}
    </button>
  );
}

const LEVELS = [
  { key: "music", label: "Music" },
  { key: "effects", label: "Effects" },
  { key: "voice", label: "Voices" },
] as const;

/** The three levels, for the back-of-house menu. */
export function SoundLevels() {
  const settings = useSound();
  return (
    <fieldset className="levels">
      <legend>Sound</legend>
      <div className="levels__switch">
        <SoundSwitch variant="word" />
        <small>Music, the room, and each assistant&rsquo;s opening line, spoken.</small>
      </div>
      {LEVELS.map(({ key, label }) => (
        <label key={key} className="levels__row">
          <span>{label}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(settings[key] * 100)}
            disabled={!settings.on}
            onChange={(event) => setSound({ [key]: Number(event.target.value) / 100 })}
            aria-valuetext={`${Math.round(settings[key] * 100)} percent`}
          />
          <output>{Math.round(settings[key] * 100)}</output>
        </label>
      ))}
    </fieldset>
  );
}
