/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_USE_NANOCLAW?: string;
  readonly VITE_OPENCLAW_AGENT_ID?: string;
  readonly VITE_DEFAULT_ENEMY?: string;
  readonly VITE_OPENCLAW_AGENTS?: 'single' | 'multi';
  readonly VITE_CLAUDE_AGENTS?: 'single' | 'multi';
  readonly VITE_OPENCLAW_AGENT_COMMANDER?: string;
  readonly VITE_OPENCLAW_AGENT_PRODUCTION?: string;
  readonly VITE_OPENCLAW_AGENT_COMBAT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
