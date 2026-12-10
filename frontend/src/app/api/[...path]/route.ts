import { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function proxyRequest(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
): Promise<Response> {
  const { path } = await context.params;
  const backendBase = (
    process.env.BACKEND_INTERNAL_URL || 'http://localhost:4000'
  ).replace(/\/$/, '');

  const search = req.nextUrl.search || '';
  const targetUrl = `${backendBase}/api/${path.map(encodeURIComponent).join('/')}${search}`;

  const forwardHeaders = new Headers();
  const contentType = req.headers.get('content-type');
  if (contentType) forwardHeaders.set('content-type', contentType);
  const cookie = req.headers.get('cookie');
  if (cookie) forwardHeaders.set('cookie', cookie);
  const accept = req.headers.get('accept');
  if (accept) forwardHeaders.set('accept', accept);
  const range = req.headers.get('range');
  if (range) forwardHeaders.set('range', range);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const upstream = await fetch(targetUrl, {
    method: req.method,
    headers: forwardHeaders,
    body: hasBody ? req.body : undefined,
    ...(hasBody ? { duplex: 'half' } : {}),
    redirect: 'manual',
    signal: req.signal,
  } as RequestInit);

  const resHeaders = new Headers();
  const copyHeaderNames = [
    'content-type',
    'content-disposition',
    'x-content-type-options',
    'cache-control',
    'content-length',
    'accept-ranges',
    'content-range',
    'x-accel-buffering',
  ];

  for (const name of copyHeaderNames) {
    const val = upstream.headers.get(name);
    if (val) resHeaders.set(name, val);
  }

  // Forward all Set-Cookie headers intact for HttpOnly JWT auth
  const setCookies =
    typeof upstream.headers.getSetCookie === 'function'
      ? upstream.headers.getSetCookie()
      : [];
  if (setCookies.length > 0) {
    for (const sc of setCookies) {
      resHeaders.append('set-cookie', sc);
    }
  } else {
    const singleCookie = upstream.headers.get('set-cookie');
    if (singleCookie) resHeaders.append('set-cookie', singleCookie);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: resHeaders,
  });
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PUT = proxyRequest;
export const PATCH = proxyRequest;
export const DELETE = proxyRequest;
