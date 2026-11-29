/// <reference types="vite/client" />

/** The only build-time variables the client reads (see `config/env.ts`). */
interface ImportMetaEnv {
  readonly VITE_DATA_MODE?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_ENABLE_ROAD_CONDITIONS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
