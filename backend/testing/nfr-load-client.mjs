import { Agent, request } from 'node:http';
import { performance } from 'node:perf_hooks';
import { parentPort, workerData } from 'node:worker_threads';

const agent = new Agent({ keepAlive: true, maxSockets: 100, maxFreeSockets: 100 });

function send({ path, body, ...options }) {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const req = request(workerData + path, { agent, ...options }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        try {
          const elapsed = performance.now() - started;
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()), elapsed });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('Benchmark HTTP request timed out')));
    req.end(body);
  });
}

parentPort.on('message', async requests => {
  try {
    parentPort.postMessage({ results: await Promise.all(requests.map(send)) });
  } catch (error) {
    parentPort.postMessage({ error: error.message });
  }
});
