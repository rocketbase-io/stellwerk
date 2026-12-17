// Symbole des eingebauten Browsers (Strichzeichnungen, Farbe = currentColor; Stil in browser.css `.bv-icon`).

const Svg = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
  <svg className="bv-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden>
    {children}
  </svg>
)

/** Terminal und Browser nebeneinander. */
export const SplitIcon = (): React.JSX.Element => (
  <Svg>
    <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
    <path d="M8 2.5v11" />
    <path d="M3.5 6h2.5M3.5 8.5h1.5" />
  </Svg>
)

/** Nur der Browser, über die ganze Fläche. */
export const FullIcon = (): React.JSX.Element => (
  <Svg>
    <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
    <path d="M1.5 5.5h13" />
  </Svg>
)

export const CloseIcon = (): React.JSX.Element => (
  <Svg>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Svg>
)

export const GlobeIcon = (): React.JSX.Element => (
  <Svg>
    <circle cx="8" cy="8" r="6.5" />
    <path d="M1.5 8h13M8 1.5c-2.2 2.4-2.2 10.6 0 13M8 1.5c2.2 2.4 2.2 10.6 0 13" />
  </Svg>
)

export const ExternalIcon = (): React.JSX.Element => (
  <Svg>
    <path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" />
  </Svg>
)
