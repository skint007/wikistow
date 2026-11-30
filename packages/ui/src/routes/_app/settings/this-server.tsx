import { createFileRoute } from '@tanstack/react-router';
import { ThisServerSection } from '../../../plugins/this-server';

export const Route = createFileRoute('/_app/settings/this-server')({
  component: ThisServerSection,
});
