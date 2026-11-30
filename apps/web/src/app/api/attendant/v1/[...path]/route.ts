import type { NextRequest } from 'next/server';
import { handleAttendantBff } from '@/lib/attendant-bff/handler';

type Context = { params: Promise<{ path: string[] }> };

const handle = async (request: NextRequest, { params }: Context) => handleAttendantBff(request, (await params).path);

export const GET = handle;
export const POST = handle;
