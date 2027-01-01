import type { Metadata } from 'next';
import { HoyScreen } from '@/components/HoyScreen';

export const metadata: Metadata = {
  title: 'Hoy · Siestica',
};

export default function HoyPage() {
  return <HoyScreen />;
}
