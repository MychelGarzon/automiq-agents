import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
    resolve: {
        alias: {
            '@automiq/client': src('./packages/client/src/index.ts'),
            '@automiq/mcp': src('./packages/mcp/src/index.ts'),
        },
    },
    test: { include: ['packages/*/test/**/*.test.ts'] },
});
