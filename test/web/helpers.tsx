import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';

export interface Call {
  method: string;
  path: string;
  /** Path plus query string. */
  url: string;
  body: unknown;
  /** The body as sent when it isn't a JSON string (a File upload). */
  rawBody?: unknown;
  headers: Record<string, string>;
}

/** A handler returns a JSON body (status 200), or [status, body]. */
export type Handler = (call: Call) => unknown;

export const reply = (status: number, body: unknown) => ({ __status: status, body });

/**
 * Stubs global fetch with routes keyed "METHOD /path" (query string ignored). Unknown routes answer 404.
 * Returns the list of calls made, in order.
 */
export function mockApi(routes: Record<string, Handler | object | unknown[]>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const method = (init.method ?? 'GET').toUpperCase();
      const path = String(input).split('?')[0]!;
      const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const call: Call = { method, path, url: String(input), body, headers };
      if (init.body !== undefined && typeof init.body !== 'string') call.rawBody = init.body;
      calls.push(call);
      const route = routes[`${method} ${path}`];
      if (route === undefined) return new Response(JSON.stringify({ code: 'not_found', error: 'Not found' }), { status: 404 });
      const out = typeof route === 'function' ? (route as Handler)(call) : route;
      if (out && typeof out === 'object' && '__status' in out) {
        const r = out as { __status: number; body: unknown };
        return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.__status });
      }
      return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  return calls;
}

export function renderWithProviders(ui: ReactElement, { route = '/' }: { route?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}
