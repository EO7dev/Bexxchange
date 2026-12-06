import React from 'react';
import type { User } from 'firebase/auth';
import { LogIn, LogOut, Menu, X } from 'lucide-react';
import { Button } from '../../components/ui/button';

export type ActiveRoute = 'marketplace' | 'sell' | 'activity' | 'admin';

interface NavbarProps {
  activeRoute: ActiveRoute;
  onNavigate: (route: ActiveRoute) => void;
  user: User | null;
  pendingCount: number;
  isAdmin: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

export function Navbar({
  activeRoute,
  onNavigate,
  user,
  pendingCount,
  isAdmin,
  onSignIn,
  onSignOut,
}: NavbarProps) {
  const [mobileOpen, setMobileOpen] = React.useState(false);

  const navItems: { id: ActiveRoute; label: string }[] = [
    { id: 'marketplace', label: 'Marketplace' },
    { id: 'sell', label: 'Sell Item' },
    { id: 'activity', label: 'My Activity' },
    {
      id: 'admin',
      label: isAdmin && pendingCount > 0 ? `Admin Review (${pendingCount})` : 'Admin Review',
    },
  ];

  const shortName = user?.displayName
    ? user.displayName.split(' ')[0]
    : user?.email?.split('@')[0] ?? 'Account';

  const handleNav = (id: ActiveRoute) => {
    onNavigate(id);
    setMobileOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 bg-card/95 backdrop-blur-sm border-b border-border">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-element Brand Wordmark */}
        <button
          type="button"
          onClick={() => handleNav('marketplace')}
          className="text-xl font-semibold tracking-tight text-foreground whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
          style={{ fontFamily: 'var(--font-heading)' }}
        >
          bexxchange
        </button>

        {/* Zone 2: 4 Single-line Navigation Links */}
        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-7 text-sm font-medium"
        >
          {navItems.map((item) => {
            const isActive = activeRoute === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`relative py-1 whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm ${
                  isActive
                    ? 'text-foreground font-semibold'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-primary"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="flex items-center gap-3 shrink-0">
          {user ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onSignOut}
              className="hidden md:inline-flex items-center gap-2 whitespace-nowrap shrink-0 h-9 px-4 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{shortName} · Sign Out</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={onSignIn}
              className="hidden md:inline-flex items-center gap-2 whitespace-nowrap shrink-0 h-9 px-4 cursor-pointer"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Sign In</span>
            </Button>
          )}

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="md:hidden inline-flex items-center justify-center h-10 w-10 rounded-md border border-border text-foreground hover:bg-muted transition-colors"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="md:hidden border-t border-border bg-card px-4 py-4 space-y-2">
          {navItems.map((item) => {
            const isActive = activeRoute === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`w-full text-left px-3 py-2.5 rounded-md text-sm transition-colors ${
                  isActive
                    ? 'bg-secondary text-foreground font-semibold'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          <div className="pt-2 border-t border-border">
            {user ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setMobileOpen(false);
                  onSignOut();
                }}
                className="w-full justify-center gap-2"
              >
                <LogOut className="h-4 w-4" />
                <span>{shortName} · Sign Out</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="default"
                onClick={() => {
                  setMobileOpen(false);
                  onSignIn();
                }}
                className="w-full justify-center gap-2"
              >
                <LogIn className="h-4 w-4" />
                <span>Sign In with Google</span>
              </Button>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
