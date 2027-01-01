import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { SiesticaProvider } from '@/data/SiesticaContext';
import { SupabaseAuthProvider } from '@/data/SupabaseAuthContext';

const nunitoSans = localFont({
  src: './fonts/nunito-sans-variable.ttf',
  weight: '400 900',
  variable: '--font-nunito-sans',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Siestica · Prototipo local',
  description: 'Prototipo local de Siestica con identidad Cuna lunar y datos ficticios.',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/cuna-lunar-symbol.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#FFF8EF' },
    { media: '(prefers-color-scheme: dark)', color: '#180E38' },
  ],
};

const themeInitScript = `try{var s=localStorage.getItem('color-scheme');var m=document.querySelector('meta[name="color-scheme"]');if(m){m.content=(s==='light'||s==='dark')?s:'light dark';}}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className={nunitoSans.variable} suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" suppressHydrationWarning />
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <SupabaseAuthProvider>
          <SiesticaProvider>{children}</SiesticaProvider>
        </SupabaseAuthProvider>
      </body>
    </html>
  );
}
