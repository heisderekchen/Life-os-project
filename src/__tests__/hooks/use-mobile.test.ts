import { describe, expect, it } from 'vitest'
import { isMobileViewport } from '@/hooks/use-mobile'

describe('isMobileViewport', () => {
  it.each([320, 375, 390, 430])('uses the mobile layout at %ipx', (width) => {
    expect(isMobileViewport({
      innerWidth: width,
      screenWidth: width,
      hasCoarsePointer: true,
    })).toBe(true)
  })

  it('keeps a phone in the mobile layout when Safari requests desktop width', () => {
    expect(isMobileViewport({
      innerWidth: 980,
      screenWidth: 390,
      hasCoarsePointer: true,
    })).toBe(true)
  })

  it.each([[844, 390], [768, 700], [920, 820], [1280, 820]])('keeps compact touch navigation after folding or rotating (%i x short edge %i)', (innerWidth, screenWidth) => {
    expect(isMobileViewport({ innerWidth, screenWidth, hasCoarsePointer: true })).toBe(true)
  })

  it('keeps a desktop mouse layout at unfolded widths', () => {
    expect(isMobileViewport({ innerWidth: 920, screenWidth: 820, hasCoarsePointer: false })).toBe(false)
  })

  it('does not switch a zoomed touch laptop to the mobile layout', () => {
    expect(isMobileViewport({
      innerWidth: 980,
      screenWidth: 1440,
      hasCoarsePointer: true,
    })).toBe(false)
  })

  it('keeps a large tablet-sized touch display on the desktop layout', () => {
    expect(isMobileViewport({
      innerWidth: 980,
      screenWidth: 1024,
      hasCoarsePointer: true,
    })).toBe(false)
  })
})
