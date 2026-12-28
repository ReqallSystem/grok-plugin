/**
 * The part of `fetch` that ReqallClient uses, over node:http(s).
 *
 * For hosts that start one process per hook: the built-in fetch keeps sockets
 * open, which delays a short process and can crash Node on exit under Windows.
 */
import { request as http } from 'node:http';
import { request as https } from 'node:https';

export function httpFetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const send = target.protocol === 'http:' ? http : https;
    const req = send(target, {
      method, signal, agent: false,
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        // Redirects are not followed, so the key never reaches another host.
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        headers: { get: (name) => res.headers[name.toLowerCase()] ?? null },
        text: async () => Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
