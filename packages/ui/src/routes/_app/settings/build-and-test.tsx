import { createFileRoute } from '@tanstack/react-router';
import { BuildAndTestSection } from '../../../plugins/build-and-test';

export const Route = createFileRoute('/_app/settings/build-and-test')({
  component: BuildAndTestSection,
});
