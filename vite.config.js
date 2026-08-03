import { defineConfig } from 'vite';

export default defineConfig({
  root: '.',
  publicDir: 'public',

  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    minify: 'terser',
    cssCodeSplit: false,
    target: 'es2020',
    sourcemap: false,

    terserOptions: {
      compress: {
        drop_console: ['log'],
        drop_debugger: true
      }
    },

    rollupOptions: {
      output: {
        manualChunks: {
          'webgl': [
            '/js/webgl/three-manager.ts',
            '/js/webgl/scene-controller.ts',
            '/js/webgl/rose-mesh.ts',
            '/js/webgl/shaders/rose.ts',
            '/js/webgl/shaders/dither.ts',
            '/js/webgl/shaders/displacement.ts'
          ]
        },
        assetFileNames: (assetInfo) => {
          const ext = assetInfo.name.split('.').pop();
          if (ext === 'css') return 'assets/css/[name]-[hash][extname]';
          return `assets/${ext}/[name]-[hash][extname]`;
        },
        chunkFileNames: 'assets/js/[name]-[hash].js',
        entryFileNames: 'assets/js/[name]-[hash].js'
      }
    }
  },

  server: {
    port: 8000,
    host: '127.0.0.1',
    open: false,
    proxy: {
      '/api': {
        target: 'https://folionaut.spencerjireh.com',
        changeOrigin: true,
      }
    }
  },

  preview: {
    port: 8000,
    host: '127.0.0.1'
  }
});
