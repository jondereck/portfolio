import { redirect } from 'next/navigation';

export default async function MobileCompletePage({
  searchParams,
}: {
  searchParams: Promise<{ ticket?: string }>;
}) {
  const params = await searchParams;
  const ticket = params.ticket || '';
  redirect(`/api/mobile/auth/google/complete?ticket=${encodeURIComponent(ticket)}`);
}
