// Node.js server entry point for Workers for Platforms Example
import express from 'express';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import appHandler from './index';
import type { Env, KVNamespace, Dispatcher } from './env';

const app = express();
const PORT = 3000;

// In-memory KV Store
const kvData = new Map<string, string>();
const workerCodeData = new Map<string, string>();

const mockKV: KVNamespace = {
  async get(key: string): Promise<string | null> {
    return kvData.get(key) ?? null;
  },
  async put(key: string, value: string): Promise<void> {
    kvData.set(key, value);
  },
  async delete(key: string): Promise<void> {
    kvData.delete(key);
  },
  async list(): Promise<{ keys: { name: string }[] }> {
    return {
      keys: Array.from(kvData.keys()).map((name) => ({ name })),
    };
  },
};

// Worker Script Sandbox Evaluator
function evaluateWorkerScript(code: string): { fetch: (req: Request, env?: unknown, ctx?: unknown) => Promise<Response> } {
  let cleanedCode = code.trim();
  if (cleanedCode.includes('export default')) {
    cleanedCode = cleanedCode.replace(/export\s+default\s+/, 'return ');
  }
  const fn = new Function('Request', 'Response', 'Headers', 'URL', 'URLSearchParams', 'console', cleanedCode);
  const handler = fn(Request, Response, Headers, URL, URLSearchParams, console);

  if (handler && typeof handler.fetch === 'function') {
    return handler;
  }
  if (typeof handler === 'function') {
    return { fetch: handler };
  }
  throw new Error('Worker script must export a default object with a fetch method.');
}

const mockDispatcher: Dispatcher = {
  get(scriptName: string) {
    return {
      fetch: async (request: Request): Promise<Response> => {
        const code = workerCodeData.get(scriptName);
        if (!code) {
          throw new Error(`Worker not found: ${scriptName}`);
        }
        const runner = evaluateWorkerScript(code);
        return await runner.fetch(request, env, {});
      },
    };
  },
  register(scriptName: string, code: string) {
    workerCodeData.set(scriptName, code);
  },
};

// Seed sample worker
const sampleWorkerCode = `export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const name = url.searchParams.get('name') || 'World';

    return new Response('Hello ' + name + '! This is a user Worker running on Workers for Platforms.', {
      headers: { 'Content-Type': 'text/plain' }
    });
  }
};`;

kvData.set('my-worker', 'my-worker');
workerCodeData.set('my-worker', sampleWorkerCode);

const env: Env = {
  dispatcher: mockDispatcher,
  WORKER_MAPPINGS: mockKV,
  DISPATCH_NAMESPACE_NAME: process.env.DISPATCH_NAMESPACE_NAME || 'workers-for-platforms-example-project',
  CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || '',
  CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || '',
};

// Handle all requests by converting Node HTTP requests into Web Standard Request/Response
app.all('*', async (req: ExpressRequest, res: ExpressResponse) => {
  try {
    const host = req.headers.host || `localhost:${PORT}`;
    const protocol = req.protocol || 'http';
    const fullUrl = `${protocol}://${host}${req.originalUrl || req.url}`;

    // Read body if method has payload
    let bodyBuffer: Buffer | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      if (chunks.length > 0) {
        bodyBuffer = Buffer.concat(chunks);
      }
    }

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined) {
        if (Array.isArray(value)) {
          for (const item of value) {
            headers.append(key, item);
          }
        } else {
          headers.set(key, value);
        }
      }
    }

    const webRequest = new Request(fullUrl, {
      method: req.method,
      headers,
      body: bodyBuffer,
      // @ts-expect-error duplex required in Node fetch for streaming body
      duplex: bodyBuffer ? 'half' : undefined,
    });

    const webResponse = await appHandler.fetch(webRequest, env);

    res.status(webResponse.status);
    webResponse.headers.forEach((val, key) => {
      res.setHeader(key, val);
    });

    const arrayBuffer = await webResponse.arrayBuffer();
    res.send(Buffer.from(arrayBuffer));
  } catch (error) {
    console.error('Server error handling request:', error);
    res.status(500).send('Internal Server Error');
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Workers for Platforms app listening on http://0.0.0.0:${PORT}`);
});
