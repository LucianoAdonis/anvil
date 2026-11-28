## What and why

<!-- One or two sentences. Link the issue if there is one. -->

## Checklist

- [ ] `cargo test -p anvil-core` passes
- [ ] `pnpm test` and `pnpm typecheck` pass
- [ ] New logic in `anvil-core` has unit tests; tests use fixtures, never real engines or downloads
- [ ] UI changes go through `src/lib/api.ts` and have a page test
- [ ] Benchmark or profile changes keep the thinking state and parallel slots explicit
- [ ] No local paths, addresses or tokens in results, fixtures or logs
