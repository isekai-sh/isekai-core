/**
 * A local stand-in for a ComfyUI server. Like the real one it remembers the result of every
 * prompt id until it restarts. Each submitted prompt ends at once with the next result.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** An error message, `success`, or `running` for a prompt that stays in the queue. */
export type FakeResult = 'success' | 'running' | { error: string };

export async function startFakeComfy() {
  const prompts: string[] = [];
  const history: Record<string, unknown> = {};
  let running: string[] = [];
  let results: FakeResult[] = [];
  let fallback: FakeResult = 'success';
  let server: Server;
  let port = 0;

  const listen = () =>
    new Promise<void>((resolve) => {
      server = createServer(async (request, response) => {
        const reply = (body: unknown) => {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify(body));
        };
        const url = request.url ?? '';
        if (url === '/queue') {
          return reply({ queue_running: running.map((id) => [0, id]), queue_pending: [] });
        }
        if (url.startsWith('/history/')) {
          const id = decodeURIComponent(url.slice('/history/'.length));
          return reply(history[id] ? { [id]: history[id] } : {});
        }
        if (url === '/prompt') {
          let body = '';
          for await (const chunk of request) body += chunk;
          const id = JSON.parse(body).prompt_id as string;
          const result = results.shift() ?? fallback;
          prompts.push(id);
          if (result === 'running') running.push(id);
          else {
            history[id] = {
              status:
                result === 'success'
                  ? { status_str: 'success', completed: true, messages: [] }
                  : {
                      status_str: 'error',
                      completed: false,
                      messages: [['execution_error', { exception_message: result.error }]],
                    },
            };
          }
          return reply({ prompt_id: id });
        }
        if (url === '/internal/logs/raw') return reply({ entries: [] });
        reply({ system: { os: 'posix' } });
      });
      server.listen(port, '127.0.0.1', resolve);
    });

  await listen();
  port = (server!.address() as AddressInfo).port;

  const goOffline = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });

  return {
    url: `http://127.0.0.1:${port}`,
    /** Every prompt id submitted, in order. */
    prompts,
    /** Results of the next prompts, then `afterwards` for all others. */
    answerWith(next: FakeResult[], afterwards: FakeResult = 'success') {
      results = [...next];
      fallback = afterwards;
    },
    goOffline,
    goOnline: listen,
    /** A restart forgets the queue and the history. */
    forget() {
      running = [];
      for (const id of Object.keys(history)) delete history[id];
    },
    close: goOffline,
  };
}
