---
'@credo-ts/didcomm': patch
---

`provision()`, which also runs at startup for `mediatorInvitationUrl`, now finishes a mediation setup that an earlier call did not complete. Before, it returned any mediation record it found for the connection. A request that could not be sent, or whose grant arrived after the wait timed out, left the agent without a default mediator on every later start, so message pickup never started. Now a granted mediation that is not the default is made the default, and a requested or denied one is deleted and mediation is requested again. For a DIDComm v2 connection, the keylist update that follows the grant runs as well.
