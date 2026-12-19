import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { UserConfig } from 'vite';

const publicFile = (name: string) => readFileSync(new URL('./public/' + name, import.meta.url));

// Only compiled app code, styles, and the explicit public shell can enter Cache Storage.
export function renderWorker(output: ReadonlyMap<string, string | Uint8Array>) {
  const worker = publicFile('sw.js').toString('utf8');
  const shell = new Map(
    [...output].filter(([name]) => name === 'index.html' || /^assets\/[\w.-]+\.(js|css)$/.test(name)),
  );
  for (const name of [
    'manifest.webmanifest',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-maskable.png',
  ]) {
    shell.set(name, publicFile(name));
  }
  const paths = [...shell.keys()].sort();
  const digest = createHash('sha256').update(worker);
  for (const path of paths) digest.update(path).update(shell.get(path)!);
  const manifest = { version: digest.digest('hex'), paths: paths.map((path) => '/' + path) };
  return worker.replace('self.__SHELL_MANIFEST__', JSON.stringify(manifest));
}

export default {
  plugins: [
    {
      name: 'winterwise-offline-shell',
      apply: 'build',
      enforce: 'post',
      generateBundle(_, bundle) {
        const files = new Map<string, string | Uint8Array>();
        for (const file of Object.values(bundle)) {
          files.set(file.fileName, file.type === 'chunk' ? file.code : file.source);
        }
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: renderWorker(files) });
      },
    },
    {
      name: 'winterwise-dev-mocks',
      apply: 'serve',
      configureServer(server) {
        // Serve the installed MSW version at root scope without copying it to the production build.
        server.middlewares.use((request, response, next) => {
          if (request.method !== 'GET' || request.url?.split('?')[0] !== '/mockServiceWorker.js')
            return next();
          const file = createRequire(import.meta.url).resolve('msw/mockServiceWorker.js');
          response.setHeader('Content-Type', 'text/javascript');
          response.setHeader('Cache-Control', 'no-store');
          response.end(readFileSync(file));
        });
      },
    },
  ],
} satisfies UserConfig;
