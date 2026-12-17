export function releaseVersion(o: {
  channel: 'develop' | 'release'
  base: string
  tags: string[]
  run: string
  input?: string
}): string
