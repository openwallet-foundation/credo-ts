## Common Tasks

All should be run from the root of the repository unless specified otherwise

- To test a file run `pnpm test <filename>`
- For linting and formatting run `pnpm style:fix`
- For creating a changeset (changelog entry) run `pnpm changeset`. Changes to `@credo-ts/drizzle-storage` get their own changeset, separate from the package whose records they store.
- To build all packages run `pnpm build`. To build a specific package run `pnpm build` from the package directory.

## Changesets

- Keep a changeset short and to the point: what changed for the user, plus one code sample if it adds or changes config or API, or otherwise a few short bullet points. Leave out internals and how it used to work.

## Code comments

- Comments explain what the code doesn't show, such as why or a constraint. Keep them short, usually one sentence. This applies to JSDoc too.

## Records

- When adding or changing properties on a `Record` class, also update its drizzle storage: the postgres and sqlite tables and the record adapter in `packages/drizzle-storage/src`, then generate migrations with `pnpm cli:local:generate` from `packages/drizzle-storage`.
- Records store KMS keys as a `Kms.KmsKeyReference` (`keyId` and `kmsBackend`), not as the `kid` of a stored jwk. When the record also needs the public key, store the jwk without `kid` next to them, as `{ publicJwk, keyId, kmsBackend }` (see `OpenId4VcIssuerRecordKey` for the access token and credential request encryption keys), and take a `Kms.PublicJwk` from `PublicJwk.fromKmsKey` in the options. Check them with `Kms.checkKmsKeyReferences`. New features set it to throw when one is missing. Existing stored keys without a backend keep working and log a warning.
