import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'Amtrak Daylight Map · Electric Relaxation',
  description:
    'Explore daylight, twilight, and night along real Amtrak routes. Compare dates, directions, and scheduled trains.',
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
