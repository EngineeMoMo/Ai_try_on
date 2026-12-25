export const DOCS: string
export const OUT: string
export function documents(): string[]
export function anchor(heading: string, taken?: Map<string, number>): string
export function target(href: string, known: string[]): string | null
export function page(name: string, source: string, known?: string[]): { title: string, html: string }
export function pages(): Map<string, string>
