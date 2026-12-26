import type { Metadata, Viewport } from 'next';
import { Hind_Siliguri, Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

// Downloaded once by the build and served by the app itself.
const latin = Plus_Jakarta_Sans({
  subsets: ['latin'],
  variable: '--font-latin',
});
const bangla = Hind_Siliguri({
  subsets: ['bengali'],
  weight: ['400', '600'],
  variable: '--font-bangla',
});

export const metadata: Metadata = {
  title: { default: 'Bhorsha Driver', template: '%s · Bhorsha Driver' },
  description: 'Go online, take rides and see what you earn.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0b7266',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${latin.variable} ${bangla.variable}`}>
      <body>{children}</body>
    </html>
  );
}
