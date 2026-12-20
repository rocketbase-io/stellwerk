/** Ampel aus dem App-Icon (resources/icon.svg) – Logofarben, in jedem Stil gleich. */
export function BrandMark({ className }: { className: string }): React.JSX.Element {
  return (
    <svg className={className} viewBox="18 2.5 28 59" aria-hidden="true">
      <rect x="19" y="3.5" width="26" height="57" rx="10" fill="#18203a" stroke="#131b2d" strokeWidth="2" />
      <circle cx="32" cy="15.5" r="6.8" fill="#ff4b4b" />
      <circle cx="32" cy="32" r="6.8" fill="#ffc531" />
      <circle cx="32" cy="48.5" r="6.8" fill="#3ee06b" />
    </svg>
  )
}
