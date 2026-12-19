/** Rechner mit Fuß: steht für „anderes Gerät“. */
export function DeviceIcon({ size = 13 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      className="rmt-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="3" width="12" height="8" rx="1.2" />
      <path d="M6 13.5h4M8 11v2.5" />
    </svg>
  )
}
