import type { Metadata } from 'next';
import { PerfilScreen } from '@/components/PerfilScreen';

export const metadata: Metadata = {
  title: 'Perfil · Siestica',
};

export default function PerfilPage() {
  return <PerfilScreen />;
}
