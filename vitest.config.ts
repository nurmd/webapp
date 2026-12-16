import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  define: {
    global: 'globalThis',
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      events: 'events',
    },
  },
  test: {
    globals: true,
    environment: 'happy-dom',
    // Render-heavy suites can exceed 30s when the full suite + coverage saturates the
    // device CPU; isolated runs of the same tests finish in ~1-2s.
    testTimeout: 60000,
    hookTimeout: 30000,
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    coverage: {
      provider: 'v8',
      all: true,
      reporter: ['text-summary', 'text', 'json-summary', 'html'],
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'node_modules/',
        'dist/',
        'coverage/',
        'scripts/',
        'android/',
        'android-native/',
        'public/',
        'src/__tests__/**',
        '**/*.test.*',
        '**/*.spec.*',
        '**/*.d.ts',
        'src/main.tsx',
        'src/vite-env.d.ts',
      ],
      // Baseline 2026-12-16: global 72.84% stmts / 71.85% branch / 52.22% funcs / 72.84% lines,
      // accounting 91.52% / 76.28% / 98.15% / 91.52%, db 87.25% / 78.85% / 89.25% / 87.25%
      thresholds: {
        statements: 70,
        branches: 69,
        functions: 50,
        lines: 70,
        'src/core/accounting/**': {
          statements: 89,
          branches: 74,
          functions: 96,
          lines: 89,
        },
        'src/services/db/**': {
          statements: 85,
          branches: 76,
          functions: 87,
          lines: 85,
        },
      },
    },
  },
});
