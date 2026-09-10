// e2e/lib/ports.ts
const base = Number(process.env.E2E_PORT_BASE ?? 45000);
export const AGENT_COUNT = 3;
export const PORTS = {
  base,
  bootstrap: base,
  status: base + 99,
  admin: Array.from({ length: AGENT_COUNT }, (_, i) => base + 101 + i),
  app: Array.from({ length: AGENT_COUNT }, (_, i) => base + 201 + i),
  ui: Number(process.env.E2E_UI_PORT ?? 5599),
};
