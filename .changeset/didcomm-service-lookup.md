---
'@credo-ts/didcomm': patch
---

- DIDComm v2.0 services are no longer skipped when resolving the services of a DID. A v2.0 service has the `DIDCommMessaging` type with a string `serviceEndpoint` and `routingKeys` beside it. Before, the endpoint was read as a DIDComm v2.1 `serviceEndpoint` object, so the service was dropped with no error. This affected `DidCommDocumentService.resolveServicesFromDid` and sending messages.
- A DID URL whose fragment names a service with a relative id, such as `did:example:123#inline-0` for a service with id `#inline-0`, now finds that service. This affects `DidCommDocumentService.resolveServicesFromDid` and `getSupportedDidCommVersionsFromDidDoc`. Before, they returned no services or threw, although Credo creates such ids itself.
