/**
 * Stoppuhr im Strichstil der übrigen Icons (16er-Raster, `currentColor`).
 * `live` = es wird gerade gearbeitet → der Zeiger läuft langsam um.
 */
export function TimeIcon({ live = false, size = 14 }: { live?: boolean; size?: number }): React.JSX.Element {
  return (
    <svg
      className={`time-icon ${live ? 'live' : ''}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      {/* Krone und Drücker */}
      <path d="M6.5 1.75h3M8 1.75v1.5M12.6 3.9l.9-.9" />
      {/* Gehäuse */}
      <circle cx="8" cy="9.25" r="5.5" />
      {/* Viertel-Markierungen */}
      <path className="ti-ticks" d="M8 4.6v.7M12.65 9.25h-.7M8 13.9v-.7M3.35 9.25h.7" />
      {/* Zeiger */}
      <path className="ti-hand" d="M8 9.25 10.1 7.15" />
      <circle className="ti-hub" cx="8" cy="9.25" r=".6" />
    </svg>
  )
}
