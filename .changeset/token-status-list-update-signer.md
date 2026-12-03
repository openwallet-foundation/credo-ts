---
'@credo-ts/core': patch
---

Updating a JWT token status list now sets the `x5c` or `kid` header and the `iss` claim from the signer of the update, the same way creating one does. Before, the update kept those of the previous token, so updating with a certificate of a new key failed, and updating with another certificate or verification method gave a token whose header did not point to the key that signed it. The other claims of the previous token are kept. After a certificate renewal, verifiers that require the status list chain to match the credential chain need the new certificate as a trusted `status` certificate, or you can keep updating with the old certificate until the credentials issued with it expire.
