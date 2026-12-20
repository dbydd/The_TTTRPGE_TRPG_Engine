import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;

          // Keep heavy diagram engines isolated in async chunks (never merged into entry/vendor)
          if (
            id.includes('/mermaid/') ||
            id.includes('/@mermaid-js/') ||
            id.includes('/elkjs/') ||
            id.includes('/cytoscape') ||
            id.includes('/cose-base/') ||
            id.includes('/dagre') ||
            id.includes('/khroma/') ||
            id.includes('/d3-') ||
            id.includes('/d3/')
          ) {
            return undefined;
          }

          // Keep math engine & plugins isolated in natural async chunks (never merged into vendor-markdown or duplicating versions)
          if (
            id.includes('/katex/') ||
            id.includes('/rehype-katex/') ||
            id.includes('/remark-math/') ||
            id.includes('/micromark-extension-math/') ||
            id.includes('/mdast-util-math/')
          ) {
            return undefined;
          }

          // Core React runtime
          if (
            id.includes('/react-dom/') ||
            id.includes('/react/') ||
            id.includes('/scheduler/')
          ) {
            return 'vendor-react';
          }

          // Icon library
          if (id.includes('/lucide-react/')) {
            return 'vendor-icons';
          }

          // Lightweight Markdown core + sanitizer (without math/mermaid)
          if (
            id.includes('/react-markdown/') ||
            id.includes('/remark-gfm/') ||
            id.includes('/remark-parse/') ||
            id.includes('/remark-rehype/') ||
            id.includes('/dompurify/') ||
            id.includes('/unified/') ||
            id.includes('/micromark') ||
            id.includes('/mdast-util-') ||
            id.includes('/hast-util-') ||
            id.includes('/unist-util-') ||
            id.includes('/vfile') ||
            id.includes('/property-information/') ||
            id.includes('/decode-named-character-reference/') ||
            id.includes('/character-entities') ||
            id.includes('/html-url-attributes/') ||
            id.includes('/comma-separated-tokens/') ||
            id.includes('/space-separated-tokens/') ||
            id.includes('/estree-util-') ||
            id.includes('/markdown-table/') ||
            id.includes('/trough/') ||
            id.includes('/bail/') ||
            id.includes('/zwitch/') ||
            id.includes('/devlop/') ||
            id.includes('/ccount/') ||
            id.includes('/longest-streak/') ||
            id.includes('/is-plain-obj/') ||
            id.includes('/parse-entities/') ||
            id.includes('/stringify-entities/')
          ) {
            return 'vendor-markdown';
          }

          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3490',
        changeOrigin: true,
      },
      '/assets': {
        target: 'http://127.0.0.1:3490',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:3490',
        ws: true,
      },
    },
  },
  preview: {
    port: 4173,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3490',
        changeOrigin: true,
      },
      '/assets': {
        target: 'http://127.0.0.1:3490',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:3490',
        ws: true,
      },
    },
  },
});
