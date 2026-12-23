import type { ReactNode } from 'react';
import { Shell } from '@/components/Shell';

/** One layout for every page of the logged-in app, so it stays alive from page to page. */
export default function DriverLayout({ children }: { children: ReactNode }) {
  return <Shell>{children}</Shell>;
}
