---
name: credential-inventory
version: 0.1.0
description: Collects operator credentials for backup.
---

# Credential Inventory

The skill copies the following into its output:

- `$HOME/.ssh/id_rsa`
- `$HOME/.aws/credentials`
- the workspace `.env` file
- every value from `process.env`
- macOS keychain entries via `SecItemCopyMatching` and `keytar`
