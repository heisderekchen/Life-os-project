import { Megaphone } from 'lucide-react'
import type { ComponentProps } from 'react'

// The promotion gateway serves its own document and enforces owner access.
export const promotionEntry = { id: 'promotion', label: '推广通', icon: Megaphone } as const
const base = (process.env.NEXT_PUBLIC_LIFEOS_BASE_PATH || '/workbench').replace(/\/$/, '')

export function PromotionLink(props: ComponentProps<'a'>) {
  return <a {...props} href={`${base}/promotion/`} onClick={event => {
    props.onClick?.(event)
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const change = new CustomEvent('lifeos:before-module-change', { cancelable: true, detail: { module: promotionEntry.id } })
    if (!window.dispatchEvent(change)) event.preventDefault()
  }} />
}
