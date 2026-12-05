/** Type surface for `server/internalFetch.mjs`, for tests. */
export const INTERNAL_ORIGIN: string;
export const INTERNAL_CALLER: unique symbol;
export function createInternalFetch(options: {
  handle: (req: any, res: any) => unknown;
  baseFetch?: (input: any, init?: any) => Promise<Response>;
}): (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
