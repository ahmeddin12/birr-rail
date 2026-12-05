import { redirect } from 'next/navigation';

/** Payments are where people start. */
export default function HomePage() {
  redirect('/payments');
}
