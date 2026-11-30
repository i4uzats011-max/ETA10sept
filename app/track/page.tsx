import { redirect } from 'next/navigation';

export default function TrackRootPage() {
  // If user opens /track without token, automatically direct to test tracking link
  redirect('/track/test');
}
