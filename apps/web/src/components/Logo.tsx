import type { CSSProperties } from 'react';

/**
 * The WFP emblem as a single-colour shape that takes the current text colour, so it sits
 * on any background (white on purple, purple on white, lilac in dark mode) with no white box.
 * The shape is /wfp-emblem.svg, traced from the logo in the reference report.
 */
const MASK: CSSProperties = {
  WebkitMaskImage: 'url(/wfp-emblem.svg)',
  maskImage: 'url(/wfp-emblem.svg)',
  WebkitMaskSize: 'contain',
  maskSize: 'contain',
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskPosition: 'center',
  maskPosition: 'center',
};

export function WfpEmblem({
  className = '',
  label = 'WFP',
}: {
  className?: string;
  label?: string;
}) {
  return (
    <span
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      className={`inline-block shrink-0 bg-current ${className}`}
      style={MASK}
    />
  );
}

const TILE = {
  sm: 'h-9 w-9 rounded-[10px] p-[5px]',
  md: 'h-11 w-11 rounded-xl p-1.5',
  lg: 'h-14 w-14 rounded-2xl p-2',
} as const;

/** The app mark: a white emblem on a purple tile. Looks the same in light and dark themes. */
export function LogoTile({ size = 'md' }: { size?: keyof typeof TILE }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center bg-gradient-to-br from-[#7c3aed] to-[#4c1d95] text-white shadow-sm ring-1 ring-black/5 ${TILE[size]}`}
    >
      <WfpEmblem className="h-full w-full" />
    </span>
  );
}
