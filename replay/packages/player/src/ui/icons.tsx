// Small inline icons, sized by font-size (1em) and coloured by currentColor.
import type { SVGProps } from "react";

const base = (p: SVGProps<SVGSVGElement>) => ({ width: "1em", height: "1em", viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": true, ...p });

export const Shield = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Z" /></svg>
);
export const Helmet = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M12 3C7 3 3 7 3 12v3h4l2 3h10v-6c0-5-3-9-7-9Zm-7 9a7 7 0 0 1 7-7v5H5Z" /></svg>
);
export const Kit = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M14.5 2 13 6.5 9 8l2.5 2.5L4 18l2 2 7.5-7.5L16 15l1.5-4L22 9.5 14.5 2Z" /></svg>
);
export const Bomb = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M4 8h16v10H4zM7 5h4v3H7zm6 0h4v3h-4zM7 11h4v2H7zm0 3h10v1.5H7z" /></svg>
);
export const Skull = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M12 2a9 9 0 0 0-9 9c0 3 1.5 5.2 3.5 6.5V21h3v-2h1v2h3v-2h1v2h3v-3.5c2-1.3 3.5-3.5 3.5-6.5a9 9 0 0 0-9-9ZM8.5 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4Zm7 0a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z" /></svg>
);
export const Clock = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 10.4 3.5 2.1-1 1.7L11 13.5V6h2v6.4Z" /></svg>
);
export const Boom = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="m12 1 2.4 6.2L21 5l-3.4 5.8L23 14l-6.4.9L17 22l-5-4.5L7 22l.4-7.1L1 14l5.4-3.2L3 5l6.6 2.2L12 1Z" /></svg>
);
export const Wire = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M6.6 3 3 6.6l5.4 5.4L3 17.4 6.6 21l5.4-5.4 5.4 5.4 3.6-3.6-5.4-5.4L21 6.6 17.4 3 12 8.4 6.6 3Z" /></svg>
);
export const Play = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M7 4.5v15L20 12 7 4.5Z" /></svg>
);
export const Pause = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M6 4h4.5v16H6zm7.5 0H18v16h-4.5z" /></svg>
);
export const Prev = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M6 5h2.5v14H6zm3.5 7L19 5v14l-9.5-7Z" /></svg>
);
export const Next = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M15.5 5H18v14h-2.5zM5 5l9.5 7L5 19V5Z" /></svg>
);
export const Back5 = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8Z" /></svg>
);
export const Fwd5 = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M12 5V2l5 4-5 4V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8Z" /></svg>
);
export const Headshot = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M11 2h2v4.1A6 6 0 0 1 17.9 11H22v2h-4.1A6 6 0 0 1 13 17.9V22h-2v-4.1A6 6 0 0 1 6.1 13H2v-2h4.1A6 6 0 0 1 11 6.1V2Zm1 6a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z" /></svg>
);
export const ArrowLeft = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20v-2Z" /></svg>
);
export const Keyboard = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm2 3v2h2V9H5Zm4 0v2h2V9H9Zm4 0v2h2V9h-2Zm4 0v2h2V9h-2ZM7 13v2h10v-2H7Z" /></svg>
);

export function RoundEndIcon({ reason, ...p }: { reason: string } & SVGProps<SVGSVGElement>) {
  if (reason === "bomb_exploded") return <Boom {...p} />;
  if (reason === "bomb_defused") return <Wire {...p} />;
  if (reason === "time_ran_out" || reason === "target_saved") return <Clock {...p} />;
  return <Skull {...p} />;
}
export const Stats = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M4 20V10h3.5v10H4Zm6.25 0V4h3.5v16h-3.5ZM16.5 20v-7H20v7h-3.5Z" /></svg>
);
export const Insight = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2Zm-3 17h6v1.5a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 1 9 20.5V19Z" /></svg>
);
