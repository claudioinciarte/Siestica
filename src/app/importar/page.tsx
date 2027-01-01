import type { Metadata } from 'next';
import { ImportarScreen } from '@/components/ImportarScreen';

export const metadata: Metadata = {
  title: 'Importar CSV · Siestica',
};

export default function ImportarPage() {
  return <ImportarScreen />;
}
