import type { NextRequest } from 'next/server';
import { handleAdminStream } from '@/lib/admin-bff/stream';

// A long-lived streamed answer: never prerendered or cached, and on Node for the piped body.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const GET = (request: NextRequest) => handleAdminStream(request);
