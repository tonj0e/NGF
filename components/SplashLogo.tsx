'use client'

// Animated NGF logo shown while the app opens after login (new logo, 2026-12-02): on the logo's dark navy, the blue NGF mark
// wipes in from left to right, a light sweeps across it, then "NEXT GEN FINANCE" fades in. The white "NGF" word of the
// full logo is left out on purpose. Pure CSS (see .ngf-splash in globals.css); people who ask their phone for reduced
// motion get the finished logo at once. Image: public/ngf-mark.png (transparent, cut from the logo file).
export default function SplashLogo({ overlay = false }: { overlay?: boolean }) {
  return (
    <div className={`ngf-splash ${overlay ? 'fixed inset-0 z-[100]' : 'h-screen'} flex flex-col items-center justify-center gap-7`} role="status" aria-label="Loading NGF, Next Gen Finance">
      <div className="ngf-mark relative w-[70vw] max-w-[380px]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/ngf-mark.png" alt="" width={562} height={198} className="block h-auto w-full" />
        <span className="ngf-shine" aria-hidden="true" />
      </div>
      <p className="ngf-tag">NEXT GEN FINANCE</p>
      <div className="ngf-bar h-1 w-40 overflow-hidden rounded-full"><span className="block h-full w-1/3 rounded-full" /></div>
    </div>
  )
}
