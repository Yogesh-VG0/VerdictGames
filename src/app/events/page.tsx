import { permanentRedirect } from 'next/navigation';

export default function Events() {
  permanentRedirect('/calendar?view=events');
}
