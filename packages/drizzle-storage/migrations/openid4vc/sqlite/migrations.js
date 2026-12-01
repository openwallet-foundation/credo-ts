// This file is required for Expo/React Native SQLite migrations - https://orm.drizzle.team/quick-sqlite/expo

import m0000 from './0000_initial.sql'
import m0001 from './0001_add_chained_identity.sql'
import m0002 from './0002_add_signed_issuer_metadata.sql'
import m0003 from './0003_dry_spiral.sql'
import m0004 from './0004_add_access_token_signer_kms_backend.sql'
import m0005 from './0005_add_issuer_info.sql'
import m0006 from './0006_add_credential_response_encryption.sql'
import m0007 from './0007_add_credential_request_encryption.sql'
import m0008 from './0008_add_failed_tx_code_attempts.sql'
import m0009 from './0009_add_openid4vc_versions.sql'
import m0010 from './0010_kms_key_references.sql'
import m0011 from './0011_add_credential_authorization_details.sql'
import journal from './meta/_journal.json'

export default {
  journal,
  migrations: {
    m0000,
    m0001,
    m0002,
    m0003,
    m0004,
    m0005,
    m0006,
    m0007,
    m0008,
    m0009,
    m0010,
    m0011,
  },
}
