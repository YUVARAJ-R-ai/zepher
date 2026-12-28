# Architecture

Zepher is built as a monorepo with separate concern layers:

- \`apps/cli\`: The primary interface.
- \`packages/core\`: Core logic, initialization, configurations.
- \`packages/memory\`: Memory operations and secret detection.
- \`packages/context\`: Generates context payload.
- \`packages/tasks\`, \`decisions\`, \`sessions\`: Project management state tracking.
- \`packages/skills\`, \`workflows\`: Extendable capabilities.
- \`packages/keys\`: Key manager. Public interface in \`src/index.ts\` only; the encryption (\`cipher.ts\`) and the keyring (\`holder.ts\`) each sit behind an interface. Loaded on demand, so everything else works without it.
- \`packages/mcp\`: The model context protocol server.

This layered architecture ensures there are no circular dependencies and the codebase is easy to maintain.
