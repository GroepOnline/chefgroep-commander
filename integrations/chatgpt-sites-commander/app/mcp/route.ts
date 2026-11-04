import { forwardMcpRequest } from '../../lib/upstream-proxy.mjs';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return forwardMcpRequest(request);
}

export function POST(request: Request) {
  return forwardMcpRequest(request);
}

export function DELETE(request: Request) {
  return forwardMcpRequest(request);
}

export function OPTIONS(request: Request) {
  return forwardMcpRequest(request);
}
