import { forwardRef, type SVGProps } from 'react';

// Reuse the mark declared by the original Draw.io extension's app catalog.
export const DrawioIcon = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>(function DrawioIcon(props, ref) {
  return <svg width="1em" height="1em" viewBox="0 0 32 32" {...props} ref={ref}
    aria-hidden="true" data-app-icon="drawio">
    <rect width="32" height="32" rx="6" fill="#f08705" />
    <g fill="none" stroke="#fff" strokeWidth="2">
      <path d="M16 12v6M8 22v-4h16v4" />
      <rect x="12" y="5" width="8" height="7" rx="1" />
      <rect x="4" y="22" width="8" height="6" rx="1" />
      <rect x="20" y="22" width="8" height="6" rx="1" />
    </g>
  </svg>;
});
