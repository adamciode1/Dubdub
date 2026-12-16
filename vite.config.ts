import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

/** Run the /api edge functions locally during `vite dev` (on Vercel they deploy as Edge Functions). */
function apiDev(): Plugin {
  return {
    name: 'dubdub-api-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next()
        const name = req.url.slice(5).split('?')[0].replace(/[^\w-]/g, '')
        try {
          const mod = await server.ssrLoadModule(`/api/${name}.ts`)
          const r: Response = await mod.default(new Request('http://localhost' + req.url, { method: req.method }))
          res.statusCode = r.status
          r.headers.forEach((v, k) => res.setHeader(k, v))
          if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c)
          res.end()
        } catch (e) {
          res.statusCode = 500
          res.end(String(e))
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), apiDev()],
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
})
