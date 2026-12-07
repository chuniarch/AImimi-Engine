import { fileURLToPath, URL } from 'node:url'
import { playwright } from '@vitest/browser-playwright'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))
const browserChannel = loadEnv(
  'development',
  projectRoot,
  'PLAYWRIGHT_CHANNEL'
).PLAYWRIGHT_CHANNEL?.trim()

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  test: {
    globals: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          mode: 'development',
          environment: 'node',
          include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
          exclude: ['tests/browser/**', 'tests/e2e/**']
        }
      },
      {
        extends: true,
        test: {
          name: 'browser',
          tags: [
            { name: 'full-resolution', description: 'Full-resolution ocean scene acceptance' }
          ],
          mode: 'development',
          include: ['tests/browser/**/*.test.ts', 'tests/e2e/**/*.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            provider: browserChannel
              ? playwright({ launchOptions: { channel: browserChannel } })
              : playwright(),
            instances: [{ browser: 'chromium' }]
          }
        }
      }
    ]
  }
})
