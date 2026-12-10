import { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ convId: string }> }
): Promise<Response> {
  const { convId } = await context.params;
  const backendUrl =
    process.env.BACKEND_INTERNAL_URL || 'http://localhost:4000';
  const targetUrl = `${backendUrl}/api/v1/chats/${encodeURIComponent(convId)}/messages`;

  const body = await req.text();
  const cookieHeader = req.headers.get('cookie') ?? '';

  const upstream = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    body,
    signal: req.signal,
  });

  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type':
        upstream.headers.get('Content-Type') ??
        'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
