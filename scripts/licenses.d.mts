import type { Plugin } from 'vite'

export interface PackageLicense {
  name: string
  version: string
  license?: string
  author?: string
  link: string
  texts: string[]
}
export function isAllowed(expression: string | undefined): boolean
export function packageDir(id: string): string | null
export function collectLicenses(name: string): Plugin
export function productionTree(from: string): string[]
export function describe(dir: string): PackageLicense
export function render(packages: Iterable<PackageLicense>, own: string): { text: string; problems: string[] }
