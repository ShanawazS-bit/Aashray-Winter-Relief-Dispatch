import type { ReactNode } from 'react';

export interface MobileShellProps {
  children: ReactNode;
  /** Render the terracotta hands-with-hearts portrait behind cards (enabled app-wide by default). */
  showArtBg?: boolean;
  /** Allow wider layout on desktop (Coordinator console map + queue split). */
  wide?: boolean;
  /** Extra padding at bottom when a fixed BottomNav is shown. */
  hasBottomNav?: boolean;
  className?: string;
}

export function MobileShell({ children, showArtBg = true, wide = false, hasBottomNav = false, className = '' }: MobileShellProps) {
  const classes = [
    'nb-shell',
    showArtBg ? 'nb-shell--art' : '',
    wide ? 'nb-shell--wide' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes}>
      {showArtBg && (
        <div className="nb-bg-layer" aria-hidden="true">
          <img src="/assets/app-bg.png" alt="" />
        </div>
      )}
      <div className="nb-content" style={hasBottomNav ? { paddingBottom: 'calc(76px + env(safe-area-inset-bottom))' } : undefined}>
        {children}
      </div>
    </div>
  );
}
