import type { NextRequest } from 'next/server';
import { handleAdminBff } from '@/lib/admin-bff/handler';

type Context = { params: Promise<{ path: string[] }> };

const handle = async (request: NextRequest, { params }: Context) => handleAdminBff(request, (await params).path);

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
