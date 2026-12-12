import { useEffect, useState } from 'react'

/** Current window width (px), updated on resize. Breakpoints match the Sales CSS: phone ≤767, tablet 768–1199, desktop ≥1200. */
export function useViewportWidth(): number {
  const [w, setW] = useState(() => (typeof window === 'undefined' ? 1280 : window.innerWidth))
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    window.addEventListener('orientationchange', on)
    return () => { window.removeEventListener('resize', on); window.removeEventListener('orientationchange', on) }
  }, [])
  return w
}
export const isPhoneW = (w: number) => w <= 767
export const isDesktopW = (w: number) => w >= 1200
