import { defineConfig } from 'tsup';

export default defineConfig({
    entry: ['src/cli.ts'],
    format: ['esm'],
    target: 'node20',
    clean: true,
    banner: { js: '#!/usr/bin/env node' },
    // The client is bundled in, so `npx @automiq/cli` starts fast and has one file to trust.
    noExternal: ['@automiq/client'],
});
