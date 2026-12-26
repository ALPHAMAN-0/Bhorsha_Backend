'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { initials, livePassengers } from '@/lib/rides';
import { AskSheet } from './AskSheet';
import { DriverProvider, useDriver } from './DriverProvider';
import { Icon, type IconName } from './Icon';
import { Sos } from './Sos';

/** Everything around the pages of the logged-in app. */
export function Shell({ children }: { children: ReactNode }) {
  return (
    <DriverProvider>
      <TopBar />
      <main className="shell">
        <Notices />
        {children}
      </main>
      <div className="dock">
        <AskSheet />
        <BottomNav />
      </div>
    </DriverProvider>
  );
}

function TopBar() {
  const { session, profile, online, ride } = useDriver();
  const path = plain(usePathname());
  const title = SUB_PAGES[path];
  if (title) {
    return (
      <header className="topbar sub">
        <Link href="/account/" className="back" aria-label="Back to Account">
          <Icon name="back" />
        </Link>
        <h1>{title}</h1>
        <Sos />
      </header>
    );
  }
  // Over the map of the Drive page: who is driving, and SOS.
  if (path === '' && !ride) {
    return (
      <header className="topbar over-map">
        <Link href="/account/" className="who">
          <span className="avatar" aria-hidden="true">
            {initials(session.name)}
          </span>
          <span>
            <strong>{session.name}</strong>
            {profile && <span>{online ? 'Online' : 'Offline'}</span>}
          </span>
        </Link>
        <Sos />
      </header>
    );
  }
  return (
    <header className="topbar">
      <span className="brand">Bhorsha Driver</span>
      {profile && (
        <span className={online ? 'badge online' : 'badge'}>
          {online ? 'Online' : 'Offline'}
        </span>
      )}
      <Sos />
    </header>
  );
}

/** Short news goes away after this; what the driver must not miss stays until they close it. */
const NEWS_MS = 10_000;

function Notices() {
  const { notice, hush, error } = useDriver();

  useEffect(() => {
    if (notice?.kind !== 'info') {
      return;
    }
    const timer = setTimeout(hush, NEWS_MS);
    return () => clearTimeout(timer);
  }, [notice, hush]);

  return (
    <div role="status" className="notices">
      {error && <p className="banner bad">{error}</p>}
      {notice && (
        <p className={notice.kind === 'alert' ? 'banner strong' : 'banner'}>
          <span>{notice.text}</span>
          <button
            type="button"
            className="plain"
            aria-label="Close this message"
            onClick={hush}
          >
            ✕
          </button>
        </p>
      )}
    </div>
  );
}

/** The pages under Account: the top bar shows their name and the way back. */
const SUB_PAGES: Record<string, string> = {
  '/papers': 'Documents',
  '/vehicles': 'Your vehicles',
  '/strikes': 'Strikes',
  '/trips': 'Past rides',
};

const TABS: {
  href: string;
  label: string;
  icon: IconName;
  under?: string[];
}[] = [
  { href: '/', label: 'Drive', icon: 'wheel' },
  { href: '/share/', label: 'Share', icon: 'people' },
  { href: '/flood/', label: 'Floods', icon: 'water' },
  {
    href: '/earnings/',
    label: 'Earnings',
    icon: 'money',
    under: ['/payments/return'],
  },
  {
    href: '/account/',
    label: 'Account',
    icon: 'person',
    under: Object.keys(SUB_PAGES),
  },
];

/** A path without its last slash, so /share and /share/ are the same page. */
const plain = (path: string) => path.replace(/\/$/, '');

function BottomNav() {
  const path = plain(usePathname());
  const { ride, chats } = useDriver();
  const unread = ride
    ? livePassengers(ride).reduce((n, p) => n + chats.unreadOf(p.rider_id), 0)
    : 0;

  return (
    <nav className="tabs" aria-label="Pages">
      {TABS.map(({ href, label, icon, under = [] }) => {
        const isHere = path === plain(href);
        const isUnder = under.includes(path);
        return (
          <Link
            key={href}
            href={href}
            className={isHere || isUnder ? 'here' : undefined}
            aria-current={isHere ? 'page' : isUnder ? 'true' : undefined}
          >
            <span className="tab-icon">
              <Icon name={icon} />
            </span>
            {label}
            {href === '/' && unread > 0 && (
              <span className="dot">
                {unread}
                <span className="sr-only"> new messages</span>
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
