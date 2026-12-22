import { defineConfig, devices } from '@playwright/test';

// One variable sets the port for both the preview server and the browser. Default 4173.
const port = Number(process.env['CUTRECALL_PORT'] || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`CUTRECALL_PORT must be an integer from 1 to 65535, got "${process.env['CUTRECALL_PORT']}"`);
const baseURL = `http://localhost:${port}`;
const ci = Boolean(process.env['CI']);

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: 0,
  reporter: ci ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: { baseURL, trace: 'retain-on-failure' },
  // Locally a running preview on the same port is reused. In CI a stale server is an error, never a shortcut.
  webServer: { command: 'npm run preview --workspace @cutrecall/workbench', url: baseURL, reuseExistingServer: !ci, timeout: 120_000, env: { CUTRECALL_PORT: String(port) } },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } }, testMatch: /responsive/ },
  ],
});
