import type { Metadata } from 'next';
import { HistorialScreen } from '@/components/HistorialScreen';

export const metadata: Metadata = {
  title: 'Historial · Siestica',
};

export default function HistorialPage() {
  return <HistorialScreen />;
}
