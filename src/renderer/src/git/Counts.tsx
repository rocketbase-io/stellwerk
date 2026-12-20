import { useTranslation } from 'react-i18next'

/** „↑2 ↓3“: noch nicht gepushte und noch nicht geholte Commits; nichts, wenn der Branch frisch ist. */
export function Counts({ ahead, behind }: { ahead: number; behind: number }): React.JSX.Element | null {
  const { t } = useTranslation('git')
  if (!ahead && !behind) return null
  return (
    <span className="git-counts">
      {ahead > 0 && (
        <span className="git-ahead" title={t('side.aheadTitle', { count: ahead })}>
          ↑{ahead}
        </span>
      )}
      {behind > 0 && (
        <span className="git-behind" title={t('side.behindTitle', { count: behind })}>
          ↓{behind}
        </span>
      )}
    </span>
  )
}
